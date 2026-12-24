/**
 * A project with several repositories, as the host keeps it (#914, #916).
 *
 * Two small files make a checkout part of one, and without them nothing here
 * applies: a project is its one repository, as it always was.
 *
 * - The **project file**, `$XDG_CONFIG_HOME/ralph/projects/<id>.json` (else
 *   `~/.config/ralph/projects/<id>.json`): the name, the repositories, and
 *   what belongs to the project rather than to one of them (tracker, roster,
 *   cap). Each repository's own `.ralph/` stays the authority on its base
 *   branch, gates, prompts and merge rule.
 * - The **membership marker**, `ralph-project.json` in the clone's git common
 *   directory, which every worktree of it shares. It names the project, the
 *   repository and the home repository's common directory, where the project's
 *   shared state lives.
 *
 * `membershipOf` is the one question the harness asks. Its three answers are
 * kept apart on purpose: a clone that says it belongs to a project whose file
 * cannot be read must WAIT. Read as a one-repository project it would claim
 * its siblings' tickets and build them in the wrong place.
 *
 * Filesystem reads only, and nothing of the harness is imported: the project id
 * (`loop/project-id.ts`) is read through here, and the dashboard's registry
 * reads that.
 */
import { readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

type Env = Record<string, string | undefined>;

/** A project id: lowercase letters, digits, `.`, `_` and `-`, starting alphanumeric. */
export const PROJECT_ID = /^[a-z0-9][a-z0-9._-]*$/;
/** A repository's short name in its project: it goes into a label, a folder and a unit name. */
const REPO_KEY = /^[a-z0-9][a-z0-9-]*$/;
const SLUG = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/;

export const MARKER_NAME = "ralph-project.json";

/** One repository of a project. */
export interface ProjectRepo {
  key: string;
  /** The main checkout, absolute. */
  path: string;
  /** `owner/name` on GitHub. */
  slug: string;
  /** The ticket label that sends a ticket here. */
  label: string;
}

export interface ProjectFile {
  version: 1;
  id: string;
  name: string;
  /** The key of the repository whose id and shared state are the project's. */
  home: string;
  repos: ProjectRepo[];
  /**
   * The project's `tracker` and `loops` blocks, spelled as in `.ralph/config.json`.
   * Unread here: `loop/project-config.ts` owns their rules. Absent, with one
   * repository only, means that repository's own.
   */
  tracker?: unknown;
  loops?: unknown;
  /** The most open pull requests the project's loops may have; absent for no cap. */
  maxOpenPullRequests?: number;
}

/** What a clone's marker says. */
export interface ProjectMarker {
  version: 1;
  project: string;
  repo: string;
  /** The home repository's git common directory, absolute. */
  homeGitDir: string;
}

export type Membership =
  /** No marker: today's one-repository project. */
  | { kind: "none" }
  | { kind: "member"; marker: ProjectMarker; project: ProjectFile; repo: ProjectRepo; isHome: boolean }
  /** Marked, and not to be trusted. `marker` is null when it is the marker itself that is unreadable. */
  | { kind: "unreadable"; marker: ProjectMarker | null; reason: string };

/** A checkout belongs to a project that cannot be read, so nothing may be assumed about it. */
export class ProjectUnreadableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProjectUnreadableError";
  }
}

/** The directory of the host's project files. */
export function projectFilesDir(env: Env = process.env): string {
  return join(env.XDG_CONFIG_HOME?.trim() || join(env.HOME?.trim() || homedir(), ".config"), "ralph", "projects");
}

export function projectFilePath(id: string, env: Env = process.env): string {
  if (!PROJECT_ID.test(id)) throw new Error(`'${id}' is not a project id`);
  return join(projectFilesDir(env), `${id}.json`);
}

/**
 * The git common directory of the checkout at `root`, read the way git does (a
 * linked worktree's `.git` file names its admin directory, whose `commondir`
 * names the shared one), or null when `root` is not a checkout.
 */
export function gitCommonDir(root: string): string | null {
  const dotGit = join(resolve(root), ".git");
  try {
    if (statSync(dotGit).isDirectory()) return dotGit;
    const gitdir = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, "utf8"))?.[1]?.trim();
    if (gitdir === undefined) return null;
    const admin = resolve(root, gitdir);
    try {
      return resolve(admin, readFileSync(join(admin, "commondir"), "utf8").trim());
    } catch {
      return admin; // A submodule's: its admin directory is its common one.
    }
  } catch {
    return null;
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isLine = (value: unknown): value is string => typeof value === "string" && value.trim() !== "" && !/[\r\n]/.test(value);

const FILE_KEYS = ["version", "id", "name", "home", "repos", "tracker", "loops", "maxOpenPullRequests"];
const REPO_KEYS = ["key", "path", "slug", "label"];
const MARKER_KEYS = ["version", "project", "repo", "homeGitDir"];

export const defaultRepoLabel = (key: string): string => `repo:${key}`;

/** Every problem with a project file's shape. The `tracker` and `loops` blocks are `project-config.ts`'s to judge. */
export function projectFileProblems(raw: unknown): string[] {
  if (!isObject(raw)) return ["it must be a JSON object"];
  // First and alone: a newer file's other keys would read as a list of typos.
  if (raw.version !== 1) return [`'version' must be 1; got ${JSON.stringify(raw.version)}`];
  const problems: string[] = [];
  for (const key of Object.keys(raw)) if (!FILE_KEYS.includes(key)) problems.push(`unknown key '${key}'`);
  if (typeof raw.id !== "string" || !PROJECT_ID.test(raw.id)) problems.push("'id' must be a project id (lowercase, a-z0-9 . _ -)");
  if (!isLine(raw.name)) problems.push("'name' must be a name on one line");
  if ("maxOpenPullRequests" in raw && !(Number.isInteger(raw.maxOpenPullRequests) && (raw.maxOpenPullRequests as number) >= 1)) {
    problems.push(`'maxOpenPullRequests' must be a whole number of at least 1; got ${JSON.stringify(raw.maxOpenPullRequests)}`);
  }
  if (!Array.isArray(raw.repos) || raw.repos.length === 0) return [...problems, "'repos' must name at least one repository"];

  // A label or slug is compared in any letter case, as GitHub does: two that
  // differ in case alone are one label there, and would route a ticket twice.
  const seen = { key: new Set<string>(), path: new Set<string>(), slug: new Set<string>(), label: new Set<string>() };
  const once = (field: keyof typeof seen, value: string, where: string): void => {
    if (seen[field].has(value)) problems.push(`'${where}.${field}' repeats '${value}'`);
    seen[field].add(value);
  };
  raw.repos.forEach((repo: unknown, at) => {
    const where = `repos[${at}]`;
    if (!isObject(repo)) {
      problems.push(`'${where}' must be an object`);
      return;
    }
    for (const key of Object.keys(repo)) if (!REPO_KEYS.includes(key)) problems.push(`unknown key '${where}.${key}'`);
    if (typeof repo.key === "string" && REPO_KEY.test(repo.key)) once("key", repo.key, where);
    else problems.push(`'${where}.key' must be a short name (lowercase, a-z0-9 -)`);
    if (typeof repo.path === "string" && isAbsolute(repo.path)) once("path", resolve(repo.path), where);
    else problems.push(`'${where}.path' must be an absolute path`);
    if (typeof repo.slug === "string" && SLUG.test(repo.slug)) once("slug", repo.slug.toLowerCase(), where);
    else problems.push(`'${where}.slug' must be 'owner/name'`);
    if ("label" in repo && !isLine(repo.label)) problems.push(`'${where}.label' must be a label name`);
    else if (typeof repo.key === "string") once("label", (isLine(repo.label) ? repo.label.trim() : defaultRepoLabel(repo.key)).toLowerCase(), where);
  });
  if (typeof raw.home !== "string" || !seen.key.has(raw.home)) {
    problems.push(`'home' must be the key of one of 'repos'; got ${JSON.stringify(raw.home)}`);
  }
  // With several repositories no one of them can speak for the project.
  if (raw.repos.length > 1) {
    for (const key of ["tracker", "loops"]) if (!(key in raw)) problems.push(`'${key}' is required with more than one repository`);
  }
  return problems;
}

/** A project file's text as a value, or a throw that names every problem. */
export function parseProjectFile(text: string, source: string): ProjectFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ProjectUnreadableError(`${source} is not valid JSON`);
  }
  const problems = projectFileProblems(raw);
  if (problems.length > 0) throw new ProjectUnreadableError(`${source} is invalid: ${problems.join("; ")}`);
  const file = raw as ProjectFile & { repos: (Omit<ProjectRepo, "label"> & { label?: string })[] };
  return { ...file, repos: file.repos.map((repo) => ({ ...repo, label: repo.label?.trim() ?? defaultRepoLabel(repo.key) })) };
}

function parseMarker(text: string, source: string): ProjectMarker {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ProjectUnreadableError(`${source} is not valid JSON`);
  }
  if (
    !isObject(raw) || raw.version !== 1 || Object.keys(raw).some((key) => !MARKER_KEYS.includes(key)) ||
    typeof raw.project !== "string" || !PROJECT_ID.test(raw.project) ||
    typeof raw.repo !== "string" || !REPO_KEY.test(raw.repo) ||
    typeof raw.homeGitDir !== "string" || !isAbsolute(raw.homeGitDir)
  ) {
    throw new ProjectUnreadableError(`${source} is not a project marker`);
  }
  return raw as unknown as ProjectMarker;
}

/** Whether the clone whose git common directory is `commonDir` carries exactly this marker. */
export function hasMarker(commonDir: string, marker: ProjectMarker): boolean {
  const path = join(commonDir, MARKER_NAME);
  try {
    const found = parseMarker(readFileSync(path, "utf8"), path);
    return found.project === marker.project && found.repo === marker.repo && physical(found.homeGitDir) === physical(marker.homeGitDir);
  } catch {
    return false;
  }
}

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? (error as Error).message;
const physical = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

/**
 * Where what a project's repositories share is kept (claims, sleep, the host
 * lease): the home repository's git common directory, given the caller's own.
 * A project of one repository, home itself included, keeps it where it always
 * was, so joining a second repository moves nothing (#917).
 *
 * Only the marker is asked, never the project file: a lease must stay
 * renewable while that file cannot be read. A marker that cannot be read
 * leaves the caller its own directory, and that is safe because nothing is
 * claimed under one (`projectProblem`, `loop/project-config.ts`). Never throws.
 */
export function sharedStateDir(commonDir: string): string {
  const path = join(commonDir, MARKER_NAME);
  try {
    return parseMarker(readFileSync(path, "utf8"), path).homeGitDir;
  } catch {
    return commonDir;
  }
}

/** Which project the checkout at `root` belongs to, and as which of its repositories. Never throws. */
export function membershipOf(root: string, env: Env = process.env): Membership {
  const common = gitCommonDir(root);
  if (common === null) return { kind: "none" };
  const markerPath = join(common, MARKER_NAME);
  let text: string;
  try {
    text = readFileSync(markerPath, "utf8");
  } catch (error) {
    if (codeOf(error) === "ENOENT") return { kind: "none" };
    return { kind: "unreadable", marker: null, reason: `${markerPath} cannot be read (${codeOf(error)})` };
  }

  let marker: ProjectMarker | null = null;
  const unreadable = (reason: string): Membership => ({ kind: "unreadable", marker, reason });
  try {
    marker = parseMarker(text, markerPath);
    const path = projectFilePath(marker.project, env);
    let fileText: string;
    try {
      fileText = readFileSync(path, "utf8");
    } catch (error) {
      return unreadable(`this checkout belongs to project '${marker.project}', and ${path} cannot be read (${codeOf(error)})`);
    }
    const project = parseProjectFile(fileText, path);
    if (project.id !== marker.project) return unreadable(`${path} is project '${project.id}', not '${marker.project}'`);
    const repo = project.repos.find((entry) => entry.key === marker!.repo);
    if (repo === undefined) return unreadable(`${path} does not list this checkout's repository '${marker.repo}'`);
    // A copied clone carries its original's marker, and two clones working as
    // one repository would each believe the other's claims are its own.
    const listed = gitCommonDir(repo.path);
    if (listed === null || physical(listed) !== physical(common)) {
      return unreadable(`${path} has repository '${repo.key}' at ${repo.path}, which is not this checkout`);
    }
    const home = project.repos.find((entry) => entry.key === project.home)!;
    const homeGitDir = gitCommonDir(home.path);
    if (homeGitDir === null || physical(homeGitDir) !== physical(marker.homeGitDir)) {
      return unreadable(`${markerPath} names ${marker.homeGitDir} as the home repository, and ${path} has it at ${home.path}`);
    }
    return { kind: "member", marker, project, repo, isHome: repo.key === project.home };
  } catch (error) {
    return unreadable((error as Error).message);
  }
}

/** The key of the checkout's repository when its project has several, for a name or a record that must say which; else null. Never throws. */
export function severalReposKey(root: string, env: Env = process.env): string | null {
  const membership = membershipOf(root, env);
  return membership.kind === "member" && membership.project.repos.length > 1 ? membership.repo.key : null;
}
