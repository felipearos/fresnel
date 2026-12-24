/**
 * Adding a project and setting it up, as registry decisions over
 * `onboarding.ts` (#350, #306).
 *
 *   - `POST /api/projects` with `{ source: "local", path }` or
 *     `{ source: "github", repo }` adds a project, answered 201;
 *     `{ source: "github" }` may carry `parent`, the folder to clone into, and
 *     either a `name`, which gives the project a file of its own (#926);
 *   - `GET /api/projects/sources` lists the checkouts found on this host and
 *     the folder a clone lands in by default;
 *   - `GET /api/github/repos` lists the operator's repos to pick from;
 *   - `POST /api/projects/pick-folder` opens the host's folder dialog and
 *     answers the folder chosen, for the local checkout's Browse button. It is
 *     a POST because it opens a window on the host, which a prefetch must not;
 *   - under a project, `GET /api/setup` is its derived status, `GET
 *     /api/setup/defaults` a pre-filled candidate config, `POST
 *     /api/setup/validate` every problem with a candidate, and `POST
 *     /api/setup` writes it on a setup branch and opens the PR. A candidate
 *     with no `requiredChecks` also needs `acknowledgeNoRequiredChecks: true`.
 *     The last three take `?repo=<key>` for another of the project's
 *     repositories (#926), whose setup PR is its own.
 *   - the Tracker connector (#338): `POST /api/setup/tracker/test` asks what a
 *     Linear or Jira token can see, and `POST /api/setup/tracker/save` stores
 *     it on this host for the project's loops after testing it again. Both
 *     hand the token to `tracker/tracker.ts` on stdin and to nothing else.
 *     `POST /api/setup/tracker/remove` deletes the stored credential (#161).
 *   - the Secrets connector: `POST /api/setup/secrets/test` asks the host's
 *     Doppler CLI what it is signed in to and which projects and configs it
 *     sees. Doppler keeps its own sign-in, so no token crosses this route.
 *
 * The dispatcher owns the path, the method and the 405. An `OnboardingError`
 * is the refusal it names, answered with its status and `{ error, message }`,
 * plus `path` when a clone target already exists and `problems` when a config
 * is invalid. `GET /api/projects` is `projects-group.ts`'s row (#355).
 *
 * `GET /api/setup` is not an observation read: for a project that is not
 * ready it fetches the base branch and asks `gh` for the setup PR, which is
 * how a merge is noticed with no refresh. `onboarding.ts` caches the answer,
 * and a ready project costs one local `cat-file`.
 *
 * Without the deps no row here is served; without a project the `/api/setup*`
 * rows are not, since each one is about a project.
 */
import { json } from "./command-requests";
import type { OnboardingRefusal, ProjectSetupView, ProjectView } from "./contracts";
import type { LocalContext } from "./local-world";
import { OnboardingError, type Onboarding } from "./onboarding";
import { repositoryProject } from "./project-repos-group";
import { NOT_SERVED, type RouteAnswer, type RouteRefusal, type RouteWorld } from "./route-table";

export interface OnboardingGroupDeps {
  onboarding: Onboarding;
  /** The project a scoped handler serves; absent at the top level, where no `/api/setup*` row is served. */
  project?: ProjectView;
}

type SetupRows = Pick<
  RouteWorld<LocalContext>,
  | "GET /api/setup"
  | "POST /api/setup"
  | "GET /api/setup/defaults"
  | "POST /api/setup/validate"
  | "POST /api/setup/tracker/test"
  | "POST /api/setup/tracker/save"
  | "POST /api/setup/tracker/remove"
  | "POST /api/setup/secrets/test"
>;

type ProjectsRows = Pick<
  RouteWorld<LocalContext>,
  | "POST /api/projects"
  | "POST /api/projects/pick-folder"
  | "GET /api/github/repos"
  | "GET /api/projects/sources"
>;

type OnboardingRows = SetupRows & ProjectsRows;

const SETUP_NOT_SERVED: SetupRows = {
  "GET /api/setup": NOT_SERVED,
  "POST /api/setup": NOT_SERVED,
  "GET /api/setup/defaults": NOT_SERVED,
  "POST /api/setup/validate": NOT_SERVED,
  "POST /api/setup/tracker/test": NOT_SERVED,
  "POST /api/setup/tracker/save": NOT_SERVED,
  "POST /api/setup/tracker/remove": NOT_SERVED,
  "POST /api/setup/secrets/test": NOT_SERVED,
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const invalid = (message: string): OnboardingError => new OnboardingError(400, "InvalidRequest", message);

/** The request's JSON object, or an `OnboardingError` 400: the onboarding refusals all share one shape. */
async function readBody(request: Request): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw invalid("the request body must be JSON");
  }
  if (!isObject(body)) throw invalid("the request body must be a JSON object");
  return body;
}

const text = (body: Record<string, unknown>, key: string): string => {
  const value = body[key];
  if (typeof value !== "string" || value.trim() === "") throw invalid(`'${key}' is required`);
  return value.trim();
};

// An OnboardingError is the refusal it names; anything else propagates to the
// server's own error mapping, so a fault still surfaces as a 500.
function refused(error: unknown): RouteRefusal {
  if (!(error instanceof OnboardingError)) throw error;
  const extra = Object.keys(error.extra).length > 0 ? { extra: error.extra } : {};
  return { status: error.status, error: error.name, message: error.message, ...extra };
}

const answering = <Body>(work: () => Promise<RouteAnswer<Body>>): Promise<RouteAnswer<Body> | RouteRefusal> =>
  work().catch(refused);

function projectsRows(onboarding: Onboarding): ProjectsRows {
  return {
    "POST /api/projects": ({ context }) =>
      answering(async () => {
        const body = await readBody(context.request);
        const source = body.source;
        const name = body.name === undefined || body.name === null || body.name === "" ? null : text(body, "name");
        if (source === "local") return { status: 201, body: await onboarding.addLocal(text(body, "path"), name) };
        if (source === "github") {
          const parent = body.parent === undefined || body.parent === null ? null : text(body, "parent");
          return { status: 201, body: await onboarding.addFromGithub(text(body, "repo"), parent, name) };
        }
        throw invalid("'source' must be 'local' or 'github'");
      }),
    "POST /api/projects/pick-folder": () => answering(async () => ({ body: await onboarding.pickFolder() })),
    "GET /api/github/repos": () => answering(async () => ({ body: { repos: await onboarding.githubRepos() } })),
    "GET /api/projects/sources": () => answering(async () => ({ body: await onboarding.sources() })),
  };
}

function setupRows(project: ProjectView, onboarding: Onboarding): SetupRows {
  /** What a setup row is about: the project's first repository, or the one `?repo=` names. */
  const target = (search: URLSearchParams): { project: ProjectView; coders?: string[] } => {
    const key = search.get("repo");
    if (key === null) return { project };
    const repository = repositoryProject(project, key);
    if (repository === null) throw new OnboardingError(404, "UnknownRepository", `this project has no repository '${key}'`);
    return { project: repository.project, coders: repository.file.coders };
  };
  return {
    "GET /api/setup": () => answering(async () => ({ body: await onboarding.status(project) })),
    "POST /api/setup": ({ context, search }) =>
      answering(async () => {
        const body = await readBody(context.request);
        return {
          body: await onboarding.submit(target(search).project, body.config, {
            acknowledgeNoRequiredChecks: body.acknowledgeNoRequiredChecks === true,
          }),
        };
      }),
    "GET /api/setup/defaults": ({ search }) =>
      answering(async () => {
        const about = target(search);
        return { body: await onboarding.defaults(about.project, about.coders) };
      }),
    "POST /api/setup/validate": ({ context, search }) =>
      answering(async () => {
        const body = await readBody(context.request);
        return { body: await onboarding.validate(target(search).project, body.config) };
      }),
    "POST /api/setup/tracker/test": ({ context }) =>
      answering(async () => ({ body: await onboarding.testTracker(project, await readBody(context.request)) })),
    "POST /api/setup/tracker/save": ({ context }) =>
      answering(async () => ({ body: await onboarding.saveTracker(project, await readBody(context.request)) })),
    "POST /api/setup/tracker/remove": () => answering(async () => ({ body: await onboarding.removeTracker(project) })),
    "POST /api/setup/secrets/test": ({ context }) =>
      answering(async () => ({ body: await onboarding.testSecrets(project, await readBody(context.request)) })),
  };
}

export function onboardingGroup(deps: OnboardingGroupDeps | undefined): OnboardingRows {
  if (deps === undefined) {
    return {
      ...SETUP_NOT_SERVED,
      "POST /api/projects": NOT_SERVED,
      "POST /api/projects/pick-folder": NOT_SERVED,
      "GET /api/github/repos": NOT_SERVED,
      "GET /api/projects/sources": NOT_SERVED,
    };
  }
  return {
    ...projectsRows(deps.onboarding),
    ...(deps.project === undefined ? SETUP_NOT_SERVED : setupRows(deps.project, deps.onboarding)),
  };
}

/**
 * Refuse a start on a project that is not `ready`: no loop runs against a
 * half-onboarded repo. Null when the project is ready.
 */
export async function refuseUnlessReady(project: ProjectView, onboarding: Onboarding): Promise<Response | null> {
  let view: ProjectSetupView;
  try {
    view = await onboarding.status(project);
  } catch (error) {
    // An OnboardingError already says what could not be told; anything else is wrapped.
    const message =
      error instanceof OnboardingError
        ? error.message
        : `cannot tell whether ${project.id} is set up: ${error instanceof Error ? error.message : String(error)}`;
    return json({ error: "ProjectStatusUnknown", message } satisfies OnboardingRefusal, 503);
  }
  return view.status === "ready" ? null : notReady(project, view);
}

/**
 * Answer a read that failed on a project that is not `ready` with where the
 * project stands, rather than the failure: a project with no committed config
 * has no roster to read, which is expected until setup lands. Null when the
 * project is ready or its status cannot be read, so the failure stands.
 *
 * Asked only once a read has failed, so a ready project's reads cost nothing
 * more, and a project whose loops read fine without a committed config keeps
 * being observed.
 */
export async function explainUnlessReady(project: ProjectView, onboarding: Onboarding): Promise<Response | null> {
  let view: ProjectSetupView;
  try {
    view = await onboarding.status(project);
  } catch {
    return null;
  }
  return view.status === "ready" ? null : notReady(project, view);
}

function notReady(project: ProjectView, view: ProjectSetupView): Response {
  const why =
    view.status === "setup-pending"
      ? `its setup PR is not merged yet (${view.pr?.url ?? "open"})`
      : `its .ralph/config.json is not on origin/${view.baseBranch}`;
  return json(
    { error: "ProjectNotReady", message: `${project.id} is ${view.status}: ${why}`, status: view.status } satisfies OnboardingRefusal,
    409,
  );
}
