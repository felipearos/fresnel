/**
 * A project's repositories as registry decisions (#926), for the machine's own
 * page alone, as adding a project is:
 *
 *   - `GET /api/repos` lists them, each with where its setup stands;
 *   - `POST /api/repos` changes them, or with `dryRun: true` says what that
 *     would do and does nothing:
 *       {"action": "rename", "name": …}
 *       {"action": "cap", "max": 6 | null}   the most open pull requests of its loops
 *       {"action": "add", "path": …, "key"?, "label"?, "homeKey"?, "homeLabel"?}
 *       {"action": "remove", "key": …}
 *       {"action": "route", "ticket": 12, "repo": "<key>"}   the repository a ticket is built in
 *   - `POST /api/repos/clone` with `{repo, parent?}` clones one from GitHub and
 *     answers its folder, which is then added as any other is.
 *
 * A refusal is the harness's: a 409 whose `problems` are its own words. A CLI
 * that did not answer is a 502. A new repository's setup steps are the
 * project's own rows with `?repo=<key>` (`onboarding-group.ts`).
 */
import { commonGitDir, readRepoUrl } from "./adapter";
import { ControlRouteError, readBody } from "./command-requests";
import type { ProjectReposRequest, ProjectReposResult, ProjectReposView, ProjectRepoView, ProjectView } from "./contracts";
import type { LocalContext } from "./local-world";
import { OnboardingError, type Onboarding } from "./onboarding";
import type { ProjectReposAdapter } from "./project-repos-adapter";
import { projectFileOf, type ProjectFileView } from "./repositories";
import { NOT_SERVED, type RouteAnswer, type RouteRefusal, type RouteWorld } from "./route-table";

export interface ProjectReposGroupDeps {
  project: ProjectView;
  onboarding: Onboarding;
  repos: ProjectReposAdapter;
  /** Something about the project changed: its kept reads are out of date. */
  changed?: () => void;
}

type ReposRows = Pick<RouteWorld<LocalContext>, "GET /api/repos" | "POST /api/repos" | "POST /api/repos/clone">;

const invalid = (message: string): ControlRouteError => new ControlRouteError(400, "InvalidRequest", message);
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export function parseProjectRepos(raw: unknown): ProjectReposRequest {
  if (!isObject(raw)) throw invalid("the request body must be a JSON object");
  const text = (key: string): string => {
    const value = raw[key];
    if (typeof value !== "string" || value.trim() === "") throw invalid(`'${key}' is required`);
    return value.trim();
  };
  const optional = <Key extends string>(key: Key): { [K in Key]?: string } =>
    (raw[key] === undefined || raw[key] === null || raw[key] === "" ? {} : { [key]: text(key) }) as { [K in Key]?: string };
  if (raw.dryRun !== undefined && typeof raw.dryRun !== "boolean") throw invalid("'dryRun' must be true or false");
  const dryRun = raw.dryRun === true ? { dryRun: true } : {};
  switch (raw.action) {
    case "rename":
      return { action: "rename", name: text("name"), ...dryRun };
    case "cap":
      if (raw.max !== null && (!Number.isInteger(raw.max) || (raw.max as number) < 1)) throw invalid("'max' must be a whole number of at least 1, or null for no cap");
      return { action: "cap", max: raw.max as number | null, ...dryRun };
    case "add":
      return { action: "add", path: text("path"), ...optional("key"), ...optional("label"), ...optional("homeKey"), ...optional("homeLabel"), ...dryRun };
    case "remove":
      return { action: "remove", key: text("key"), ...dryRun };
    case "route":
      if (!Number.isInteger(raw.ticket) || (raw.ticket as number) < 1) throw invalid("'ticket' must be a ticket number");
      return { action: "route", ticket: raw.ticket as number, repo: text("repo"), ...dryRun };
    default:
      throw invalid("'action' must be one of rename, cap, add, remove, route");
  }
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

async function reposOf(project: ProjectView, onboarding: Onboarding): Promise<ProjectReposView> {
  const file = projectFileOf(commonGitDir(project.path));
  const listed: Pick<ProjectRepoView, "key" | "slug" | "label" | "path" | "home">[] = file?.repos ?? [
    { key: null, slug: readRepoUrl(project.path)?.replace(/^https?:\/\/[^/]+\//, "") ?? null, label: null, path: project.path, home: true },
  ];
  const repos = await Promise.all(
    listed.map(async ({ key, slug, label, path, home }): Promise<ProjectRepoView> => {
      const row = { key, slug, label, path, home };
      try {
        return { ...row, setup: await onboarding.status({ ...project, path }), problem: null };
      } catch (error) {
        return { ...row, setup: null, problem: message(error) };
      }
    }),
  );
  return { name: file?.name ?? null, cap: file?.cap ?? null, repos };
}

/** The repository `key` of `project` as a project to set up, or null when it has none of that name. */
export function repositoryProject(project: ProjectView, key: string): { project: ProjectView; file: ProjectFileView } | null {
  const file = projectFileOf(commonGitDir(project.path));
  const repo = file?.repos.find((entry) => entry.key === key);
  return file === null || repo === undefined ? null : { project: { ...project, path: repo.path }, file };
}

function refused(error: unknown): RouteRefusal {
  if (error instanceof OnboardingError) {
    return { status: error.status, error: error.name, message: error.message, ...(Object.keys(error.extra).length > 0 ? { extra: error.extra } : {}) };
  }
  if (error instanceof ControlRouteError) return { status: error.status, error: error.name, message: error.message };
  throw error;
}
const answering = <Body>(work: () => Promise<RouteAnswer<Body> | RouteRefusal>): Promise<RouteAnswer<Body> | RouteRefusal> => work().catch(refused);

export function projectReposGroup(deps: ProjectReposGroupDeps | undefined): ReposRows {
  if (deps === undefined) return { "GET /api/repos": NOT_SERVED, "POST /api/repos": NOT_SERVED, "POST /api/repos/clone": NOT_SERVED };
  const { project, onboarding, repos, changed } = deps;
  return {
    "GET /api/repos": () => answering(async () => ({ body: await reposOf(project, onboarding) })),
    "POST /api/repos": ({ context }) =>
      answering<ProjectReposResult>(async () => {
        const request = parseProjectRepos(await readBody(context.request));
        const answer = await repos.run(request.action === "add" ? { ...request, path: await onboarding.locate(request.path) } : request);
        if (request.dryRun !== true) changed?.();
        if (answer.ok) return { body: answer.value };
        if ("failed" in answer) return { status: 502, error: "ProjectsUnavailable", message: answer.failed };
        const [first, ...rest] = answer.refusals;
        // One reason is the message; several are a list under a plain line.
        return rest.length === 0
          ? { status: 409, error: "ProjectRefused", message: first! }
          : { status: 409, error: "ProjectRefused", message: `${answer.refusals.length} things are in the way`, extra: { problems: answer.refusals } };
      }),
    "POST /api/repos/clone": ({ context }) =>
      answering(async () => {
        const body = await readBody(context.request);
        if (!isObject(body) || typeof body.repo !== "string" || body.repo.trim() === "") throw invalid("'repo' is required");
        if (body.parent !== undefined && body.parent !== null && (typeof body.parent !== "string" || body.parent.trim() === "")) throw invalid("'parent' must be a folder");
        return { body: { path: await onboarding.clone(body.repo.trim(), typeof body.parent === "string" ? body.parent.trim() : null) } };
      }),
  };
}
