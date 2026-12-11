/**
 * The Settings page over HTTP: thin routes over agent dispatch, still on the
 * server's handler chain.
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
 * What lives here is the HTTP contract, in the shape of `lifecycle-group.ts`:
 * validate, call `agents.ts`, serialize. Whether an action went ahead or was
 * refused is agent dispatch's answer, returned as a 200 whose `outcome` says
 * so. No command, flag or path is named here.
 */
import type {
  CleanUpWorktreesResult,
  GateRunAnswer,
  GateRunStopAnswer,
  ProjectPromptsView,
  ProjectSettingsView,
  ProposeProjectResult,
  ReviewerPanelView,
  SetWorktreesResult,
  SettingsSuggestionsView,
  WorktreesFolderCheck,
} from "./contracts";
import { ControlRouteError, invalid, json, optionalText, parseConnectorEdit, parseProjectEdit, readBody } from "./command-requests";
// The edit's keys moved beside its parser when the remote page began relaying it (9B); re-exported for the parity test.
export { PROJECT_EDIT_KEYS } from "./command-requests";
import { proposeConnector, proposeProject, reviewerPanel, type AgentsDeps, type ProjectRegistryWrite } from "./agents";
import { forgetSettingsPrs, projectSettings } from "./settings";
import { projectSuggestions } from "./settings-suggestions";
import { projectPrompts } from "./settings-prompts";
import { cleanUpWorktrees } from "./worktree-cleanup";
import type { GateRunner } from "./gate-run";

/** The Settings overview of the project: a read, so the bridge may relay it. */
export const SETTINGS_PATH = "/api/settings";
/**
 * The Settings Prompts section: a read, so the bridge may relay it. Apart from
 * `SETTINGS_PATH` because it renders one prompt per roster role, a process
 * each, which the page's overview, Edit and Gates reads should not wait on.
 * The bridge still collects it at the config cadence, as it does the overview.
 */
export const SETTINGS_PROMPTS_PATH = "/api/settings/prompts";
/** The Reviewer panel (#293): a read of the checkout's rules and pull store, so the bridge may relay it. */
export const REVIEWER_PANEL_PATH = "/api/reviewer";
/**
 * Proposes the project's display name and base branch as a config PR. A
 * write, so it is local-only: the bridge relays reads and never this.
 */
export const SETTINGS_PROJECT_PATH = "/api/settings/project";
/**
 * Proposes the project's issue tracker or secrets manager (#161) as a config
 * PR. A write, so it is local-only: the remote dashboard never relays it.
 */
export const SETTINGS_CONNECTOR_PATH = "/api/settings/connector";
/**
 * Runs one of the project's gates (POST) and reads that run (GET). Local-only
 * both ways: it executes a command on the host. The gates list itself rides
 * the relayed `GET /api/settings` snapshot.
 */
export const SETTINGS_GATE_RUN_PATH = "/api/settings/gates/run";
/** Stops the project's gate run in flight. Local-only, and served with the run route. */
export const SETTINGS_GATE_STOP_PATH = "/api/settings/gates/stop";
/**
 * What the Settings page offers to add, read off the main checkout and the
 * repository. Local-only: only an operator who can edit has a use for it, and
 * the check names cost a dozen gh calls the bridge has no reason to make.
 */
export const SETTINGS_SUGGESTIONS_PATH = "/api/settings/suggestions";
/** Whether a worktrees folder would be taken, before the save. Local-only, served with the folder route. */
export const SETTINGS_WORKTREES_CHECK_PATH = "/api/settings/worktrees/check";
/**
 * Sets or clears the folder the project's new agent worktrees go in. It writes
 * this host's project registry, so it is local-only, and is served only when
 * the server was handed the registry.
 */
export const SETTINGS_WORKTREES_PATH = "/api/settings/worktrees";
/**
 * Removes the stale worktree registrations the operator confirmed (#696). It
 * changes this host's git, so it is local-only; always served, as it needs
 * nothing beyond the agents adapter.
 */
export const SETTINGS_WORKTREES_CLEANUP_PATH = "/api/settings/worktrees/cleanup";


/** Build what agent dispatch runs against for this project. */
export type AgentsFactory = () => AgentsDeps;

export interface AgentRouteOptions {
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
   * run route is not served: a runner made here would hold in-flight state
   * nobody else sees, and its one-run-per-project refusal would be a fiction.
   */
  gates?: GateRunner;
  /** The registry the worktrees folder is written to. Absent, `POST /api/settings/worktrees` is not served. */
  registry?: Pick<ProjectRegistryWrite, "setWorktrees" | "checkWorktrees">;
}

/** The agent routes that only read, and so answer GET and nothing else. */
const READ_ONLY: readonly string[] = [
  SETTINGS_PATH,
  SETTINGS_PROMPTS_PATH,
  REVIEWER_PANEL_PATH,
  SETTINGS_SUGGESTIONS_PATH,
  SETTINGS_WORKTREES_CHECK_PATH,
];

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
 * Answer an agent route, or return null when the path is not one.
 *
 * Client errors are answered here; anything else propagates to the server's
 * own error mapping.
 */
export async function handleAgentRoute(
  request: Request,
  pathname: string,
  options: AgentRouteOptions,
): Promise<Response | null> {
  const paths = [
    SETTINGS_PATH,
    SETTINGS_PROMPTS_PATH,
    REVIEWER_PANEL_PATH,
    SETTINGS_PROJECT_PATH,
    SETTINGS_CONNECTOR_PATH,
    SETTINGS_WORKTREES_CLEANUP_PATH,
    SETTINGS_SUGGESTIONS_PATH,
    ...(options.gates === undefined ? [] : [SETTINGS_GATE_RUN_PATH, SETTINGS_GATE_STOP_PATH]),
    ...(options.registry === undefined ? [] : [SETTINGS_WORKTREES_PATH, SETTINGS_WORKTREES_CHECK_PATH]),
  ];
  if (!paths.includes(pathname)) return null;
  // The reads are GET only: none has a write path, so a POST to any
  // is refused here rather than falling through to a shape that has one.
  const allowed = READ_ONLY.includes(pathname) ? ["GET"] : pathname === SETTINGS_GATE_RUN_PATH ? ["GET", "POST"] : ["POST"];
  if (!allowed.includes(request.method)) {
    return new Response("method not allowed", { status: 405, headers: { allow: allowed.join(", ") } });
  }
  try {
    const deps = options.agents();
    if (pathname === SETTINGS_PATH) {
      const registered = options.registered ?? { id: options.project ?? deps.agents.project, path: deps.agents.root, addedAt: null };
      return json((await projectSettings(deps, registered)) satisfies ProjectSettingsView);
    }
    if (pathname === SETTINGS_PROMPTS_PATH) return json((await projectPrompts(deps)) satisfies ProjectPromptsView);
    if (pathname === SETTINGS_SUGGESTIONS_PATH) {
      const checkout = options.registered?.path ?? deps.agents.root;
      return json((await projectSuggestions(deps, checkout)) satisfies SettingsSuggestionsView);
    }
    if (pathname === SETTINGS_WORKTREES_CHECK_PATH) {
      const folder = new URL(request.url).searchParams.get("folder");
      if (folder === null || folder === "") throw invalid("'folder' is required: the folder to check");
      const id = options.registered?.id ?? options.project ?? deps.agents.project;
      let verdict: { problem: string | null; willCreate: boolean };
      try {
        // Non-null: the path is only served when a registry was handed over.
        verdict = options.registry!.checkWorktrees(id, folder);
      } catch (error) {
        // A check is advice while typing: an unreadable registry is its
        // answer, not a 500, and the save meets the same registry and says so.
        verdict = { problem: `the project registry could not be read: ${error instanceof Error ? error.message : String(error)}`, willCreate: false };
      }
      const { problem, willCreate } = verdict;
      const staying = await deps.agents.worktreesInFolder();
      return json({ folder, problem, willCreate, staying: staying.ok ? staying.value : null } satisfies WorktreesFolderCheck);
    }
    if (pathname === SETTINGS_GATE_STOP_PATH) {
      const checkout = options.registered?.path ?? deps.agents.root;
      const runner = options.gates!;
      // Answered once the run has settled, so `stopped` says what ended it.
      return json((await runner.stop(checkout)) satisfies GateRunStopAnswer);
    }
    if (pathname === SETTINGS_GATE_RUN_PATH) {
      // The main checkout is both where the gate runs and the runner's key,
      // so projects sharing one runner never refuse each other.
      const checkout = options.registered?.path ?? deps.agents.root;
      const runner = options.gates!;
      if (request.method === "GET") return json({ run: runner.current(checkout) } satisfies GateRunAnswer);
      const raw = await readBody(request);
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
        return json({ run: every.view } satisfies GateRunAnswer);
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
      return json({ run: started.view } satisfies GateRunAnswer);
    }
    if (pathname === REVIEWER_PANEL_PATH) return json((await reviewerPanel(deps)) satisfies ReviewerPanelView);
    const raw = await readBody(request);
    if (pathname === SETTINGS_PROJECT_PATH) {
      const result = await proposeProject(deps, parseProjectEdit(raw));
      // The strip lists settings PRs from a minute-long cache; the PR this
      // opened must show on the read that follows, not a minute later.
      if (result.outcome === "proposed" || result.outcome === "reused") forgetSettingsPrs();
      return json(result satisfies ProposeProjectResult);
    }
    if (pathname === SETTINGS_CONNECTOR_PATH) {
      const result = await proposeConnector(deps, parseConnectorEdit(raw));
      // As for the project settings: the PR must show on the next read.
      if (result.outcome === "proposed" || result.outcome === "reused") forgetSettingsPrs();
      return json(result satisfies ProposeProjectResult);
    }
    if (pathname === SETTINGS_WORKTREES_PATH) {
      const folder = requireWorktreesFolder(raw);
      const id = options.registered?.id ?? options.project ?? deps.agents.project;
      let entry: { worktrees?: string };
      try {
        // Non-null: the path is only served when a registry was handed over.
        entry = options.registry!.setWorktrees(id, folder);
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
      return json({
        project: id,
        worktreesDir: entry.worktrees ?? defaultWorktreesDir,
        worktreesDefault: entry.worktrees === undefined,
        defaultWorktreesDir,
      } satisfies SetWorktreesResult);
    }
    if (pathname === SETTINGS_WORKTREES_CLEANUP_PATH) {
      if (!isObject(raw)) throw invalid("the body must be a JSON object with 'paths' and 'confirm'");
      confirmed(raw, "cleaning up worktrees removes git's registration of each stale worktree listed");
      return json((await cleanUpWorktrees(deps, { paths: requireCleanupPaths(raw) })) satisfies CleanUpWorktreesResult);
    }
    // Not reached: `paths` above lists only the rows answered here.
    return null;
  } catch (error) {
    if (error instanceof ControlRouteError) return json({ error: error.name, message: error.message }, error.status);
    throw error;
  }
}
