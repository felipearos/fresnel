/**
 * Changing which repositories a project has (#926), from the page's side of the
 * process boundary: it runs the harness's `projects/projects.ts`, which owns
 * the project file, the markers, the tickets' repository labels and every
 * refusal. Nothing here decides anything.
 *
 * Each verb takes the CLI's own `--dry-run`, so what the page shows before a
 * change is the plan the change will follow. The CLI is run in the project's
 * registered checkout; which project that is, it reads from there.
 */
import { join, resolve } from "node:path";

import { defaultBunPath, isRecord } from "./adapter";
import type { Env, LoopRole, ProjectReposRequest, ProjectReposResult } from "./contracts";
import { guarded, type Executor } from "./executor";

export const PROJECTS_SCRIPT = "projects/projects.ts";

/** Every verb the page runs; the read-only suite pins the list. Each is followed by its values, its options and `--json`. */
export const PROJECT_REPOS_SURFACE = {
  rename: { script: PROJECTS_SCRIPT, args: ["rename"] },
  cap: { script: PROJECTS_SCRIPT, args: ["cap"] },
  tracker: { script: PROJECTS_SCRIPT, args: ["tracker"] },
  add: { script: PROJECTS_SCRIPT, args: ["add"] },
  remove: { script: PROJECTS_SCRIPT, args: ["remove"] },
  route: { script: PROJECTS_SCRIPT, args: ["route"] },
  addLoop: { script: PROJECTS_SCRIPT, args: ["add-loop"] },
  removeLoop: { script: PROJECTS_SCRIPT, args: ["remove-loop"] },
} as const;

/** The first repository's open tickets are labelled one by one when a second joins, so a long backlog takes minutes. */
export const PROJECT_REPOS_TIMEOUT_MS = 230_000;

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
  /** The harness checkout `projects/projects.ts` is run from. */
  cliDir: string;
  /** The project's registered checkout. */
  root: string;
  bunPath?: string;
  env?: Env;
  exec: Executor;
}

/** A value that may start with a dash goes after `--`, where it cannot be read as an option. */
export function projectReposArgs(request: ProjectReposRequest): string[] {
  const dryRun = request.dryRun === true ? ["--dry-run"] : [];
  const option = (name: string, value: string | undefined): string[] => (value === undefined ? [] : [`--${name}=${value}`]);
  switch (request.action) {
    case "rename":
      return [...PROJECT_REPOS_SURFACE.rename.args, "--json", ...dryRun, "--", request.name];
    case "cap":
      return [...PROJECT_REPOS_SURFACE.cap.args, "--json", ...dryRun, "--", request.max === null ? "none" : String(request.max)];
    case "add": {
      const { path, key, label, homeKey, homeLabel } = request;
      return [...PROJECT_REPOS_SURFACE.add.args, "--json", ...dryRun, ...option("key", key), ...option("label", label), ...option("home-key", homeKey), ...option("home-label", homeLabel), "--", path];
    }
    case "remove":
      return [...PROJECT_REPOS_SURFACE.remove.args, "--json", ...dryRun, "--", request.key];
    case "route":
      return [...PROJECT_REPOS_SURFACE.route.args, "--json", ...dryRun, "--", String(request.ticket), request.repo];
  }
}

/** The repositories of the project file the CLI answers with; off-shape, none, since they are only shown. */
function reposIn(project: unknown): ProjectReposResult["repos"] {
  if (!isRecord(project) || !Array.isArray(project.repos)) return [];
  return project.repos.flatMap((repo: unknown) =>
    isRecord(repo) && typeof repo.key === "string" && typeof repo.slug === "string" && typeof repo.label === "string" ? [{ key: repo.key, slug: repo.slug, label: repo.label }] : [],
  );
}

const lines = (value: unknown): string[] | null => (Array.isArray(value) && value.every((line) => typeof line === "string") ? value : null);

export function createProjectReposAdapter(config: ProjectReposAdapterConfig): ProjectReposAdapter {
  const cliDir = resolve(config.cliDir);
  const exec = guarded(config.exec);
  const call = async (verb: string, args: string[]): Promise<ProjectReposAnswer> => {
    const { RALPH_PROJECT: _checkout, RALPH_PROJECT_ID: _id, ...env } = { ...process.env, ...config.env };
    const result = await exec({
      command: config.bunPath ?? defaultBunPath(),
      args: [join(cliDir, PROJECTS_SCRIPT), ...args],
      cwd: config.root,
      env,
    });
    const said = result.stderr.trim().split("\n").filter((line) => line !== "").at(-1);
    const failed = (what: string): ProjectReposAnswer => ({ ok: false, failed: `projects.ts ${verb} ${what}${said === undefined ? "" : `: ${said}`}` });
    if (result.status === null) return failed("did not finish. Run it again: it goes on where it stopped");
    let answer: unknown;
    try {
      answer = JSON.parse(result.stdout);
    } catch {
      return failed(`exited ${result.status} with no answer`);
    }
    if (!isRecord(answer)) return failed("printed an unexpected shape");
    const [refusals, steps, notes] = [lines(answer.refusals), lines(answer.steps), lines(answer.notes)];
    if (refusals === null || steps === null || notes === null) return failed("printed an unexpected shape");
    if (answer.ok === false && refusals.length > 0) return { ok: false, refusals };
    if (answer.ok !== true || result.status !== 0) return failed(`exited ${result.status}`);
    return { ok: true, value: { dryRun: answer.dryRun === true, steps, notes, repos: reposIn(answer.project) } };
  };
  return {
    run: (request) => call(request.action, projectReposArgs(request)),
    tracker: (block) => call("tracker", [...PROJECT_REPOS_SURFACE.tracker.args, "--json", "--", block === null ? "github" : JSON.stringify(block)]),
    loop: (edit, dryRun) => {
      const flags = ["--json", ...(dryRun ? ["--dry-run"] : [])];
      return "add" in edit
        ? call("add-loop", [...PROJECT_REPOS_SURFACE.addLoop.args, ...flags, `--role=${edit.role}`, "--", edit.add])
        : call("remove-loop", [...PROJECT_REPOS_SURFACE.removeLoop.args, ...flags, "--", edit.remove]);
    },
  };
}
