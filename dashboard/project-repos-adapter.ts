/**
 * Changing which repositories a project has (#926), from the page's side of the
 * process boundary: it runs the harness's `projects/projects.ts`, which owns
 * the project file, the markers, the tickets' repository labels and every
 * refusal. Nothing here decides anything.
 *
 * Each verb takes the CLI's own `--dry-run`, so what the page shows before a
 * change is the plan the change will follow. The CLI is run in the project's
 * registered checkout; which project that is, it reads from there.
 *
 * It asks through the harness (`cli-read.ts`), which never rejects.
 */
import { isRecord } from "./adapter";
import type { Harness, HarnessSurface } from "./cli-read";
import type { LoopRole, ProjectReposRequest, ProjectReposResult } from "./contracts";

/** What the CLI prints with `--json`, whatever status it exits with. */
interface ProjectsAnswer extends ProjectReposResult {
  ok: boolean;
  refusals: string[];
}

/** The repositories of the project file the CLI answers with; off-shape, none, since they are only shown. */
function reposIn(project: unknown): ProjectReposResult["repos"] {
  if (!isRecord(project) || !Array.isArray(project.repos)) return [];
  return project.repos.flatMap((repo: unknown) =>
    isRecord(repo) && typeof repo.key === "string" && typeof repo.slug === "string" && typeof repo.label === "string" ? [{ key: repo.key, slug: repo.slug, label: repo.label }] : [],
  );
}

const lines = (value: unknown): string[] | null => (Array.isArray(value) && value.every((line) => typeof line === "string") ? value : null);

function narrowProjects(value: unknown): ProjectsAnswer {
  const answer = isRecord(value) ? value : {};
  const [refusals, steps, notes] = [lines(answer.refusals), lines(answer.steps), lines(answer.notes)];
  if (refusals === null || steps === null || notes === null) throw new Error("printed an unexpected shape");
  return { ok: answer.ok === true, refusals, dryRun: answer.dryRun === true, steps, notes, repos: reposIn(answer.project) };
}

const SURFACE = {
  script: "projects/projects.ts",
  // The first repository's open tickets are labelled one by one when a second joins, so a long backlog takes minutes.
  timeoutMs: 230_000,
  // The project is the one of the checkout it runs in, not the one the dashboard was started in.
  without: ["RALPH_PROJECT", "RALPH_PROJECT_ID"],
  // A refusal is JSON too, with exit 1.
  answersOnFailure: true,
  narrow: narrowProjects,
};

/** Every verb the page runs; the read-only suite pins the list. Each is followed by its values, its options and `--json`. */
export const PROJECT_REPOS_SURFACE = {
  rename: { ...SURFACE, args: ["rename"] },
  cap: { ...SURFACE, args: ["cap"] },
  tracker: { ...SURFACE, args: ["tracker"] },
  add: { ...SURFACE, args: ["add"] },
  remove: { ...SURFACE, args: ["remove"] },
  route: { ...SURFACE, args: ["route"] },
  addLoop: { ...SURFACE, args: ["add-loop"] },
  removeLoop: { ...SURFACE, args: ["remove-loop"] },
} satisfies Record<string, HarnessSurface<ProjectsAnswer>>;

/** `refusals`: the CLI said no, each in its own words. `failed`: it did not answer. */
export type ProjectReposAnswer = { ok: true; value: ProjectReposResult } | { ok: false; refusals: string[] } | { ok: false; failed: string };

export interface ProjectReposAdapter {
  run(request: ProjectReposRequest): Promise<ProjectReposAnswer>;
  /** Put an agent on the project's roster, or take it off (#927). Not a request of the page's: `crew.ts` asks. */
  loop(edit: { add: string; role: LoopRole } | { remove: string }, dryRun: boolean): Promise<ProjectReposAnswer>;
  /** Set the tracker its repositories share, by its block; null is GitHub issues (#928). */
  tracker(block: Record<string, unknown> | null): Promise<ProjectReposAnswer>;
}

export interface ProjectReposAdapterConfig {
  harness: Harness;
  /** The project's registered checkout: the folder the CLI runs in. */
  root: string;
}

/** What follows the verb. A value that may start with a dash goes after `--`, where it cannot be read as an option. */
export function projectReposArgs(request: ProjectReposRequest): string[] {
  const dryRun = request.dryRun === true ? ["--dry-run"] : [];
  const option = (name: string, value: string | undefined): string[] => (value === undefined ? [] : [`--${name}=${value}`]);
  switch (request.action) {
    case "rename":
      return ["--json", ...dryRun, "--", request.name];
    case "cap":
      return ["--json", ...dryRun, "--", request.max === null ? "none" : String(request.max)];
    case "add": {
      const { path, key, label, homeKey, homeLabel } = request;
      return ["--json", ...dryRun, ...option("key", key), ...option("label", label), ...option("home-key", homeKey), ...option("home-label", homeLabel), "--", path];
    }
    case "remove":
      return ["--json", ...dryRun, "--", request.key];
    case "route":
      return ["--json", ...dryRun, "--", String(request.ticket), request.repo];
  }
}

export function createProjectReposAdapter(config: ProjectReposAdapterConfig): ProjectReposAdapter {
  const at = config.harness.at({ folder: config.root });
  const call = async (surface: HarnessSurface<ProjectsAnswer>, args: string[]): Promise<ProjectReposAnswer> => {
    const answer = await at.ask(surface, { args });
    const command = `projects.ts ${surface.args[0]}`;
    if (answer.status === null) {
      // Killed on the way, whatever it had printed: every change can be run again.
      const why = answer.ok || answer.why === `${command} did not finish` ? "" : `: ${answer.why}`;
      return { ok: false, failed: `${command} did not finish. Run it again: it goes on where it stopped${why}` };
    }
    if (!answer.ok) return { ok: false, failed: answer.why };
    const { ok, refusals, ...value } = answer.value;
    if (!ok && refusals.length > 0) return { ok: false, refusals };
    // The answer and the exit contradict each other, so neither is believed.
    if (!ok || answer.status !== 0) return { ok: false, failed: `${command} exited ${answer.status}` };
    return { ok: true, value };
  };
  return {
    run: (request) => call(PROJECT_REPOS_SURFACE[request.action], projectReposArgs(request)),
    tracker: (block) => call(PROJECT_REPOS_SURFACE.tracker, ["--json", "--", block === null ? "github" : JSON.stringify(block)]),
    loop: (edit, dryRun) => {
      const flags = ["--json", ...(dryRun ? ["--dry-run"] : [])];
      return "add" in edit
        ? call(PROJECT_REPOS_SURFACE.addLoop, [...flags, `--role=${edit.role}`, "--", edit.add])
        : call(PROJECT_REPOS_SURFACE.removeLoop, [...flags, "--", edit.remove]);
    },
  };
}
