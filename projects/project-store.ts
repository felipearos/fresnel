/**
 * What writes a project's file and its repositories' markers (#923), and the
 * only thing that does. `projects/projects.ts` is its CLI.
 *
 * A change is planned first and carried out second. The plan compares what is
 * there with what is wanted and lists the writes that are missing, in the order
 * they must happen, so a dry run is the plan alone, and a second run after an
 * interruption finds the rest of the first one's writes and nothing else.
 *
 * The order is the safety. A second repository joins as: label the open
 * tickets, write the file, mark home, mark the newcomer. Between any two of
 * those the project is either what it was, or has a repository that is not
 * ready yet, and a ticket sent there, or to nowhere, is claimed by nobody
 * (`frontier/repo-route.ts`). Running loops read all of it at their next poll.
 */
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, statSync, unlinkSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { leasePathFromGit, leaseStatus, readLeaseStore } from "../claims/claim-lease";
import { withClaimLock } from "../frontier/next-tasks";
import { currentProjectId, projectIdFor } from "../loop/project-id";
import { findSupervisor, parseLoopState, parseWorktreeRegistry, scanSupervisors, STATE_RELATIVE_PATH, writeJsonAtomically, type SupervisorScan } from "../loop/loop-state";
import { mergedTracker, parseProjectConfig, projectBlockProblems, resolveTracker, rosterEntries, type LoopEntry, type ProjectConfig } from "../loop/project-config";
import { CONFIG_RELATIVE_PATH } from "../loop/paths";
import { addressProblem, originSlug } from "../loop/push-fence";
import { registeredProject } from "../push/choices";
import { DEFAULT_ROLE, type Role } from "../roles/roles";
import { ghText } from "../tracker/command";
import { createTracker } from "../tracker/index";
import type { Tracker } from "../tracker/types";
import {
  defaultRepoLabel,
  gitCommonDir,
  hasMarker,
  MARKER_NAME,
  membershipOf,
  parseProjectFile,
  projectFilePath,
  projectFileProblems,
  type ProjectFile,
  type ProjectMarker,
  type ProjectRepo,
} from "./project-file";
import { repoConfigText } from "./repo-config";

type Env = Record<string, string | undefined>;

/** What the store asks of the world outside the two files. Injected by the tests. */
export interface StoreWorld {
  env: Env;
  now: () => number;
  scan: () => SupervisorScan;
  tracker: (config: ProjectConfig, projectId: string) => Tracker;
  /** The open pull requests of one repository, by number and body. */
  pulls: (root: string, slug: string) => Promise<{ number: number; body: string | null }[]>;
}

export const realWorld = (env: Env = process.env): StoreWorld => ({
  env,
  now: () => Date.now(),
  scan: scanSupervisors,
  tracker: (config, projectId) => createTracker(config, { projectId, env }),
  pulls: async (root, slug) =>
    JSON.parse(await ghText({ cwd: root, timeoutMs: 60_000 })(["pr", "list", "--repo", slug, "--state", "open", "--limit", "500", "--json", "number,body"])) as { number: number; body: string | null }[],
});

/** One write. `does` says it in the imperative, for the dry run and the log. */
export interface Step {
  does: string;
  run: () => void | Promise<void>;
}

export interface Plan {
  /** Why nothing may be written; the steps are then empty. */
  refusals: string[];
  steps: Step[];
  /** What the operator should know, and nothing does for them. */
  notes: string[];
  /** The project once the steps are done; null when it goes back to having no file. */
  project: ProjectFile | null;
}

/** A change that may not be made. The message is one sentence for the operator. */
export class ProjectRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProjectRefusal";
  }
}

const refused = (...refusals: string[]): Plan => ({ refusals, steps: [], notes: [], project: null });
const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const physical = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

/* ------------------------------------------------------------- what is there */

/** The project the checkout at `root` belongs to, as the file has it, or as the file would first say it. */
interface Base {
  project: ProjectFile;
  /** False: there is no file yet, and `project` is what `create` would write. */
  stored: boolean;
}

/** A key out of a folder's name: what goes into a label, a folder and a unit name. */
const keyOf = (path: string): string => basename(path).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "repo";

/** A repository's own config, whatever project it is in, or null while it is not set up. */
const configOf = (path: string): ProjectConfig | null => {
  const text = repoConfigText(path);
  return text === null ? null : parseProjectConfig(text, join(path, CONFIG_RELATIVE_PATH));
};
/** Home's. A project takes its tracker and its roster from it, so nothing can join before it is there. */
const homeConfig = (home: ProjectRepo): ProjectConfig => {
  const config = configOf(home.path);
  if (config === null) throw new ProjectRefusal(`${home.path} is not set up yet: merge its setup pull request first`);
  return config;
};
/** `owner/name` of a repository with no config to say it: where its `origin` is. */
const slugOfClone = (path: string): string => {
  const slug = originSlug(path);
  if (slug === null) throw new ProjectRefusal(`${path} has no readable remote 'origin': add it`);
  return slug;
};
const cloneOf = (path: string): string | null => {
  const common = gitCommonDir(path);
  return common === null ? null : physical(common);
};

function baseOf(root: string, env: Env): Base {
  const membership = membershipOf(root, env);
  if (membership.kind === "member") return { project: membership.project, stored: true };
  if (membership.kind === "unreadable") throw new ProjectRefusal(membership.reason);
  const { path } = projectIdFor(root);
  const own = cloneOf(path);
  if (own === null) throw new ProjectRefusal(`${root} is not a git checkout`);
  // The id its loops and its credentials already go by, whatever its folder is called.
  const id = registeredProject(path, { ...env, RALPH_PROJECT_ID: undefined });
  const file = projectFilePath(id, env);
  if (existsSync(file)) {
    // Written, and home not marked: the first half of a create or an add, or the last of a remove.
    const project = parseProjectFile(readFileSync(file, "utf8"), file);
    if (cloneOf(homeOf(project).path) === own) return { project, stored: true };
    throw new ProjectRefusal(`${file} is already the project of ${homeOf(project).path}: this checkout needs another project id`);
  }
  const config = configOf(path);
  const key = keyOf(path);
  return { stored: false, project: { version: 1, id, name: config?.displayName ?? basename(path), home: key, repos: [{ key, path, slug: config?.repo ?? slugOfClone(path), label: defaultRepoLabel(key) }] } };
}

const homeOf = (project: ProjectFile): ProjectRepo => project.repos.find((repo) => repo.key === project.home)!;

/** What a project takes from its home repository's config when a second one joins: these belong to neither from then on. */
function joinedBlocks(home: ProjectRepo): { tracker: unknown; loops: unknown; scopeLabel: string | null } {
  homeConfig(home);
  const raw = JSON.parse(repoConfigText(home.path)!) as Record<string, unknown>;
  const { scopeLabel, ...tracker } = isObject(raw.tracker) ? raw.tracker : { kind: "github" as const };
  // The scope label told this repository's tickets from its team's others. A
  // project reads them all, and the repository labels tell them apart.
  return { tracker, loops: raw.loops, scopeLabel: typeof scopeLabel === "string" ? scopeLabel : null };
}

/* ----------------------------------------------------------- what is in the way */

interface Supervisor {
  worktree: string;
  loop: string;
  /** Whether the script it was started as knows projects of several repositories. */
  knowsProjects: boolean;
}

/** The supervisors running in the worktrees of the clone at `path`. Throws when that cannot be told. */
function supervisorsOf(path: string, world: StoreWorld): Supervisor[] {
  const listed = spawnSync("git", ["worktree", "list", "--porcelain"], { cwd: path, encoding: "utf8", timeout: 15_000 });
  if (listed.status !== 0) throw new ProjectRefusal(`the worktrees of ${path} could not be listed: ${(listed.stderr || (listed.error?.message ?? "")).trim().split("\n")[0]}`);
  const scan = world.scan();
  return parseWorktreeRegistry(listed.stdout).flatMap((entry) => {
    if (entry.bare || !existsSync(entry.path)) return [];
    const liveness = findSupervisor(entry.path, scan);
    if (liveness === "dead") return [];
    if (liveness === "unknown") throw new ProjectRefusal(`it cannot be told whether a loop is running in ${entry.path}: the process table could not be read`);
    let state: ReturnType<typeof parseLoopState> = null;
    try {
      state = parseLoopState(readFileSync(join(entry.path, STATE_RELATIVE_PATH), "utf8"));
    } catch {
      // Running with no record yet: named by its folder, and too new or too old to say which.
    }
    return [{ worktree: entry.path, loop: state?.owner.loop ?? basename(entry.path), knowsProjects: state?.severalRepos === true }];
  });
}

const running = (path: string, world: StoreWorld): string[] => supervisorsOf(path, world).map(({ loop, worktree }) => `loop ${loop} is running in ${worktree}: stop it first`);

/**
 * What a repository has begun and not finished: its running supervisors, its
 * claims, and the pull requests its loops have open. Moving any of them to
 * another project, or out of one, would leave it with nobody. A question that
 * gets no answer is in the way too.
 */
async function inFlight(repo: ProjectRepo, names: readonly string[], tracker: () => Tracker, leasesOf: string | null, world: StoreWorld): Promise<string[]> {
  const found = running(repo.path, world);
  const leases = Object.values(readLeaseStore(leasePathFromGit(repo.path)).leases).filter((lease) => leasesOf === null || lease.repo === leasesOf);
  for (const lease of leases) {
    if (leaseStatus(lease, { nowMs: world.now() }) !== "expired") {
      found.push(`loop ${lease.loop} holds ticket ${lease.issue}: let it finish, or release it`);
      continue;
    }
    // A dead loop's lease outlives its claim or not; the ticket's label says which.
    try {
      const live = await tracker().live(lease.issue);
      if (live.state === "open" && live.labels.includes(lease.claim)) found.push(`ticket ${lease.issue} is still claimed for loop ${lease.loop}, which is not running: release it first`);
    } catch (error) {
      found.push(`it cannot be told whether ticket ${lease.issue} is still claimed for loop ${lease.loop}: ${message(error)}`);
    }
  }
  try {
    const stamp = new RegExp(`🤖 (${names.join("|")}) loop`, "i");
    for (const pull of await world.pulls(repo.path, repo.slug)) {
      if (stamp.test(pull.body ?? "")) found.push(`pull request #${pull.number} of ${repo.slug} is a loop's and still open: merge or close it first`);
    }
  } catch (error) {
    found.push(`the open pull requests of ${repo.slug} could not be read: ${message(error)}`);
  }
  return found;
}

/* ------------------------------------------------------------- how it is written */

const markerFor = (project: ProjectFile, repo: ProjectRepo): ProjectMarker => ({ version: 1, project: project.id, repo: repo.key, homeGitDir: gitCommonDir(homeOf(project).path)! });
const markerPath = (repo: ProjectRepo): string => join(gitCommonDir(repo.path)!, MARKER_NAME);

/** The writes that make the host say `project`: the file, then a marker in each repository, home first. */
function written(project: ProjectFile, base: Base, env: Env, before: (repo: ProjectRepo) => void = () => {}): Step[] {
  const steps: Step[] = [];
  const path = projectFilePath(project.id, env);
  if (!base.stored || JSON.stringify(project) !== JSON.stringify(base.project)) {
    steps.push({ does: `write ${path}`, run: () => writeJsonAtomically(path, project) });
  }
  for (const repo of [...project.repos].sort((a, b) => Number(b.key === project.home) - Number(a.key === project.home))) {
    const marker = markerFor(project, repo);
    if (hasMarker(gitCommonDir(repo.path)!, marker)) continue;
    steps.push({
      does: `mark ${repo.path} as repository '${repo.key}' of project '${project.id}'`,
      run: () => {
        before(repo);
        writeJsonAtomically(markerPath(repo), marker);
      },
    });
  }
  return steps;
}

const problemsWith = (project: ProjectFile): string[] => [...projectFileProblems(project), ...projectBlockProblems(project)];

/** A plan out of a change to the file's own values. */
function edited(root: string, env: Env, change: (project: ProjectFile) => ProjectFile): Plan {
  const base = baseOf(root, env);
  const project = change(base.project);
  const problems = problemsWith(project);
  if (problems.length > 0) return refused(...problems);
  return { refusals: [], steps: written(project, base, env), notes: [], project };
}

/** Give a project a file of its own, with a name and its one repository. Nothing about its loops changes. */
export function planCreate(root: string, options: { name?: string; key?: string }, world: StoreWorld): Plan {
  const base = baseOf(root, world.env);
  const { project } = base;
  const home = homeOf(project);
  if (base.stored) {
    const other = (options.name !== undefined && options.name !== project.name) || (options.key !== undefined && options.key !== home.key);
    // The same create again: an interrupted one is finished, a finished one is left alone.
    if (other || project.repos.length > 1) return refused(`this checkout already belongs to project '${project.name}' (${project.id})`);
    return { refusals: [], steps: written(project, base, world.env), notes: [], project };
  }
  const key = options.key ?? home.key;
  return edited(root, world.env, () => ({ ...project, name: options.name ?? project.name, home: key, repos: [{ ...home, key, label: defaultRepoLabel(key) }] }));
}

export const planRename = (root: string, name: string, world: StoreWorld): Plan => edited(root, world.env, (project) => ({ ...project, name }));

/** The cap on open pull requests, or none with null. */
export const planCap = (root: string, max: number | null, world: StoreWorld): Plan =>
  edited(root, world.env, ({ maxOpenPullRequests: _old, ...project }) => (max === null ? project : { ...project, maxOpenPullRequests: max }));

/**
 * `tracker` as the project file spells it. On GitHub the home repository holds
 * the issues of all, and the file says so while there are others (#924): one
 * repository alone reads its own, as a config with no tracker block does.
 */
function placed(tracker: unknown, { home, repos }: Pick<ProjectFile, "home" | "repos">): unknown {
  if (!isObject(tracker) || tracker.kind !== "github") return tracker;
  return { kind: "github", ...(repos.length > 1 ? { repo: repos.find((repo) => repo.key === home)!.slug } : {}) };
}

/**
 * Move the project to another tracker, or change how it reads the one it has
 * (#928). The loops read the file at each poll, so there is nothing to merge
 * and nothing to restart. Another tracker's numbers name other tickets: while
 * a loop holds one, the change would leave it holding a stranger's.
 */
export function planTracker(root: string, block: unknown, world: StoreWorld): Plan {
  const before = baseOf(root, world.env).project;
  if (before.tracker === undefined) return refused("this project's tracker is in its repository's own .ralph/config.json: change it there");
  const plan = edited(root, world.env, (project) => ({ ...project, tracker: placed(mergedTracker(project.tracker, block), project) }));
  if (plan.project === null) return plan;
  const { project } = plan;
  if (samePlace(before.tracker, project.tracker)) return plan;
  const held = (): string[] =>
    Object.values(readLeaseStore(leasePathFromGit(homeOf(project).path)).leases)
      .filter((lease) => leaseStatus(lease, { nowMs: world.now() }) !== "expired")
      .map((lease) => `loop ${lease.loop} holds ticket ${lease.issue}: let it finish, or release it`);
  const refusals = held();
  if (refusals.length > 0) return refused(...refusals);
  const steps = plan.steps.map((step) => ({
    ...step,
    run: () => {
      // The loops go on working while the labels are made.
      const late = held();
      if (late.length > 0) throw new ProjectRefusal(late.join("; "));
      return step.run();
    },
  }));
  const several = project.repos.length > 1;
  if (several) steps.unshift(labelStep(project, project.repos.map((repo) => repo.label), world));
  const waits = several ? `, and a loop takes only those with one of the labels ${project.repos.map((repo) => repo.label).join(", ")}` : "";
  return { ...plan, steps, notes: [`the tickets in ${trackerOf(before.tracker, homeOf(before).slug)} are not moved: from now on the project's are in ${trackerOf(project.tracker, homeOf(project).slug)}${waits}`] };
}

export interface AddOptions {
  key?: string;
  label?: string;
  /** Home's own, when the project has only it so far. */
  homeKey?: string;
  homeLabel?: string;
}

/** Add the repository checked out at `path` to the project of the checkout at `root`. */
export async function planAdd(root: string, path: string, options: AddOptions, world: StoreWorld): Promise<Plan> {
  const { env } = world;
  const base = baseOf(root, env);
  const main = projectIdFor(path).path;
  const clone = cloneOf(main);
  if (clone === null) return refused(`${path} is not a git checkout`);
  const listed = base.project.repos.find((repo) => cloneOf(repo.path) === clone);
  if (listed?.key === base.project.home) return refused(`${path} is the project's home repository already`);

  let project = base.project;
  // Null: not set up yet. It joins all the same, and its tickets wait for its setup.
  let config: ProjectConfig | null;
  try {
    config = configOf(main);
  } catch (error) {
    return refused(message(error));
  }
  if (listed === undefined) {
    const membership = membershipOf(main, env);
    if (membership.kind === "unreadable") return refused(membership.reason);
    if (membership.kind === "member") return refused(`${main} belongs to project '${membership.project.name}' (${membership.project.id}): remove it there first`);
    const home = homeOf(project);
    const alone = project.repos.length === 1;
    const joined = joinedBlocks(home);
    // Claims are recorded under it, and it is in the names of nothing yet only while there is no file.
    if (base.stored && options.homeKey !== undefined && options.homeKey !== home.key) return refused(`the home repository's key is '${home.key}' already`);
    const homeKey = (alone ? options.homeKey : undefined) ?? home.key;
    const homeLabel = !alone ? home.label : (options.homeLabel ?? (home.label === defaultRepoLabel(home.key) ? (joined.scopeLabel ?? defaultRepoLabel(homeKey)) : home.label));
    const tracker = project.tracker ?? joined.tracker;
    // A label that already told its tickets from the team's others can go on doing it, with none of them edited.
    const scope = isObject(tracker) && config !== null && trackerOf(tracker, home.slug) === trackerOf(config.tracker, config.repo) && "scopeLabel" in config.tracker ? config.tracker.scopeLabel : null;
    const key = options.key ?? keyOf(main);
    project = {
      ...project,
      home: homeKey,
      repos: [
        ...project.repos.map((repo) => (repo === home ? { ...repo, key: homeKey, label: homeLabel } : repo)),
        { key, path: main, slug: config?.repo ?? slugOfClone(main), label: options.label ?? scope ?? defaultRepoLabel(key) },
      ],
      loops: project.loops ?? joined.loops,
    };
    project = { ...project, tracker: placed(tracker, project) };
  }
  const added = project.repos.find((repo) => cloneOf(repo.path) === clone)!;

  const refusals = problemsWith(project);
  if (refusals.length > 0) return refused(...refusals);

  const steps = written(project, base, env, (repo) => {
    // Its loops may have been started since the plan was made, and from here on they would share home's claims.
    if (repo !== added) return;
    const late = running(repo.path, world);
    if (late.length > 0) throw new ProjectRefusal(late.join("; "));
  });
  if (steps.length === 0 && registryRow(added.path, env) === null) return { refusals, steps, notes: [], project };

  const address = addressProblem(added.path, added, env);
  if (address !== null) refusals.push(address);
  if (!hasMarker(clone, markerFor(project, added))) {
    const own = currentProjectId(added.path, { ...env, RALPH_PROJECT_ID: undefined });
    refusals.push(...(await inFlight(added, [...new Set([...(config?.loops ?? []), ...rosterOf(project)])], () => (config === null ? trackerFor(project, world) : world.tracker(config, own)), null, world)));
    for (const repo of base.project.repos) {
      if (cloneOf(repo.path) === clone || cloneOf(repo.path) === null) continue;
      for (const supervisor of supervisorsOf(repo.path, world)) {
        if (!supervisor.knowsProjects) refusals.push(`loop ${supervisor.loop} in ${supervisor.worktree} was started by a harness that does not know projects with several repositories: update the harness and restart it first`);
      }
    }
  }
  if (refusals.length > 0) return refused(...refusals);

  const notes: string[] = [];
  // Only when the file is about to say "several" for the first time: until then a ticket without a label is home's.
  if (base.project.repos.length === 1) steps.unshift(...(await labelling(project, base.project.tracker, world, notes)));
  else if (listed === undefined) steps.unshift(labelStep(project, [added.label], world));
  const row = registryRow(added.path, env);
  if (row !== null) {
    steps.push({ does: `take '${row}' off the dashboard's list of projects (its files on this host stay)`, run: () => dropRegistryRow(added.path, env) });
  }
  if (config === null) {
    notes.push(`${added.slug} is not set up yet: tickets labelled ${added.label} wait until its setup pull request is merged`);
    return { refusals, steps, notes, project };
  }
  const own = trackerOf(config.tracker, added.slug);
  const shared = trackerOf(project.tracker, homeOf(project).slug);
  if (own !== shared) notes.push(`tickets of ${added.slug} in ${own} are not moved: the project's tickets are in ${shared}`);
  const left = config.loops.filter((loop) => !rosterOf(project).includes(loop));
  if (left.length > 0) notes.push(`${left.join(", ")} of ${added.slug} ${left.length === 1 ? "is" : "are"} not among the project's loops`);
  return { refusals, steps, notes, project };
}

/** Where a tracker's tickets are, in words that are equal only for the same place. `slug`: the repository whose own issues it means when it names none. */
function trackerOf(tracker: unknown, slug: string): string {
  if (!isObject(tracker) || tracker.kind === "github") return `the GitHub issues of ${isObject(tracker) && typeof tracker.repo === "string" ? tracker.repo : slug}`;
  if (tracker.kind === "linear") return `Linear team ${String(tracker.team)}`;
  if (tracker.kind === "jira") return `Jira project ${String(tracker.project)}`;
  return `the local file ${String(tracker.file)}`;
}

/** Whether two tracker blocks read the same tickets, whatever else they say about them. */
function samePlace(one: unknown, other: unknown): boolean {
  const place = (tracker: unknown): string =>
    !isObject(tracker) || tracker.kind === "github" ? "github" : JSON.stringify([tracker.kind, tracker.workspace, tracker.team, tracker.site, tracker.project, tracker.file]);
  return place(one) === place(other);
}

const rosterOf = (project: ProjectFile): string[] =>
  (Array.isArray(project.loops) ? project.loops : []).flatMap((loop: unknown) => (typeof loop === "string" ? [loop] : isObject(loop) && typeof loop.name === "string" ? [loop.name] : []));

/** The project's tracker as its loops will read it, before the file says so. */
const trackerFor = (project: ProjectFile, world: StoreWorld): Tracker =>
  world.tracker({ ...homeConfig(homeOf(project)), tracker: resolveTracker(project.tracker) }, project.id);

const labelStep = (project: ProjectFile, labels: string[], world: StoreWorld): Step => ({
  does: `create the label${labels.length === 1 ? "" : "s"} ${labels.join(" and ")} where missing`,
  run: async () => {
    const { missing } = await trackerFor(project, world).ensureLabels(labels);
    if (missing.length > 0) throw new ProjectRefusal(`the tracker has no label ${missing.join(", ")} and could not create it`);
  },
});

/** Every open ticket of a project of one repository is that repository's: say so on each, while it is still true. */
async function labelling(project: ProjectFile, today: unknown, world: StoreWorld, notes: string[]): Promise<Step[]> {
  const labels = project.repos.map((repo) => repo.label);
  const home = homeOf(project);
  // Read as home reads them today: with its scope label, so the team's other tickets are not touched.
  const config = homeConfig(home);
  const { issues, cut } = await world.tracker(today === undefined ? config : { ...config, tracker: resolveTracker(today) }, project.id).openIssues();
  const plain = issues.filter((issue) => !issue.labels.some((name) => labels.some((label) => same(name, label)))).map((issue) => issue.number);
  if (cut) notes.push(`only the newest ${issues.length} open tickets were read: label the older ones ${home.label} yourself, or no loop takes them`);
  const steps = [labelStep(project, labels, world)];
  if (plain.length > 0) {
    steps.push({
      does: `label ${plain.length} open ticket${plain.length === 1 ? "" : "s"} ${home.label}`,
      run: async () => {
        const tracker = trackerFor(project, world);
        for (const number of plain) await tracker.addLabels(number, [home.label]);
      },
    });
  }
  return steps;
}

/** Take the repository `key` out of the project of the checkout at `root`. The last one, home, takes the file with it. */
export async function planRemove(root: string, key: string, world: StoreWorld): Promise<Plan> {
  const { env } = world;
  const base = baseOf(root, env);
  const { project } = base;
  if (!base.stored) return refused("this project is one repository with no project file: there is nothing to remove");
  const repo = project.repos.find((entry) => entry.key === key);
  if (repo === undefined) return refused(`project '${project.name}' has no repository '${key}' (it has ${project.repos.map((entry) => entry.key).join(", ")})`);
  const file = projectFilePath(project.id, env);

  if (repo.key === project.home) {
    if (project.repos.length > 1) return refused(`'${key}' is the home repository, which goes last: remove ${project.repos.filter((entry) => entry !== repo).map((entry) => entry.key).join(", ")} first`);
    if (project.tracker !== undefined || project.loops !== undefined) {
      return refused(`the project's tracker or loops are not those of ${repo.path}/.ralph/config.json: change them there first, or they would be lost with the project file`);
    }
    const steps: Step[] = [{ does: `remove ${file}`, run: () => rmSync(file, { force: true }) }];
    if (hasMarker(gitCommonDir(repo.path)!, markerFor(project, repo))) steps.unshift({ does: `unmark ${repo.path}`, run: () => rmSync(markerPath(repo), { force: true }) });
    return { refusals: [], steps, notes: [], project: null };
  }

  const present = cloneOf(repo.path) !== null;
  const refusals: string[] = [];
  if (present) refusals.push(...(await inFlight(repo, rosterOf(project), () => trackerFor(project, world), repo.key, world)));
  try {
    const { issues } = await trackerFor(project, world).openIssues();
    const sent = issues.filter((issue) => issue.labels.some((name) => same(name, repo.label))).map((issue) => issue.number);
    if (sent.length > 0) refusals.push(`${sent.length} open ticket${sent.length === 1 ? " is" : "s are"} labelled ${repo.label} (${sent.slice(0, 5).join(", ")}${sent.length > 5 ? ", …" : ""}): close or relabel first, or another repository could build ${sent.length === 1 ? "it" : "them"}`);
  } catch (error) {
    refusals.push(`it cannot be told which open tickets are labelled ${repo.label}: ${message(error)}`);
  }
  if (refusals.length > 0) return refused(...refusals);

  let after: ProjectFile = { ...project, repos: project.repos.filter((entry) => entry !== repo) };
  if (after.tracker !== undefined) after = { ...after, tracker: placed(after.tracker, after) };
  const notes: string[] = [];
  if (after.repos.length === 1) {
    // One repository speaks for itself again, unless the project has since moved away from what it says.
    const { tracker, loops, ...alone } = after;
    const own = joinedBlocks(homeOf(after));
    if (JSON.stringify([tracker, loops]) === JSON.stringify([own.tracker, own.loops])) after = alone;
    else notes.push(`the project keeps its own tracker and loops, which are not those of ${homeOf(after).path}/.ralph/config.json`);
  }
  const steps: Step[] = [];
  // The marker first. Its clone is then a project of its own, as it is to be, and
  // the project it left still lists it, so its tickets are held and this can be run again.
  if (present && existsSync(markerPath(repo))) steps.push({ does: `unmark ${repo.path}`, run: () => rmSync(markerPath(repo), { force: true }) });
  steps.push(...written(after, base, env));
  if (present) {
    const text = repoConfigText(repo.path);
    const own = text === null ? "" : `, on ${trackerOf((JSON.parse(text) as Record<string, unknown>).tracker, repo.slug)} as its .ralph/config.json says`;
    notes.push(`${repo.path} is a project of its own again${own}: add it to the dashboard to run loops there`);
  }
  return { refusals, steps, notes, project: after };
}

/** A project file holds the roster of several repositories. Without one, the one repository's config does, and a pull request changes it. */
const CONFIG_ROSTER = "this project's loops are in its .ralph/config.json, and change there";

/**
 * Put a loop on the project's roster. Its supervisors start in each repository
 * whose worktree is there; the roster comes last, so a loop that is on it has
 * somewhere to run.
 */
export function planAddLoop(root: string, name: string, role: Role, world: StoreWorld): Plan {
  if (baseOf(root, world.env).project.loops === undefined) return refused(CONFIG_ROSTER);
  return edited(root, world.env, (project) => {
    const loops = project.loops as LoopEntry[];
    const there = rosterEntries(loops).find((entry) => entry.name === name);
    // The same add again is no change; another role is a repeated name, which the roster's own rules refuse.
    if (there?.role === role) return project;
    return { ...project, loops: [...loops, role === DEFAULT_ROLE ? name : { name, role }] };
  });
}

/** Take a loop off the project's roster: refused while any repository has work of it in flight. */
export function planRemoveLoop(root: string, name: string, world: StoreWorld): Plan {
  const { project } = baseOf(root, world.env);
  if (project.loops === undefined) return refused(CONFIG_ROSTER);
  const refusals: string[] = [];
  for (const repo of project.repos) {
    if (cloneOf(repo.path) === null) continue;
    for (const { loop, worktree } of supervisorsOf(repo.path, world)) if (loop === name) refusals.push(`${repo.key}: loop ${name} is running in ${worktree}: stop it first`);
  }
  // One store for all of them. A dead loop's lease runs out by itself, and until then its ticket is still its own.
  for (const lease of Object.values(readLeaseStore(leasePathFromGit(homeOf(project).path)).leases)) {
    if (lease.loop === name && leaseStatus(lease, { nowMs: world.now() }) !== "expired") refusals.push(`loop ${name} holds ticket ${lease.issue}: let it finish, or release it`);
  }
  if (refusals.length > 0) return refused(...refusals);
  return edited(root, world.env, (now) => ({ ...now, loops: (now.loops as LoopEntry[]).filter((entry) => (typeof entry === "string" ? entry : entry.name) !== name) }));
}

/**
 * Send an open ticket to the repository `key`: its label on, any other
 * repository's off. The new one goes on first, so a ticket is never without one
 * halfway, only with two, which nobody claims either.
 */
export async function planRoute(root: string, number: number, key: string, world: StoreWorld): Promise<Plan> {
  const { project } = baseOf(root, world.env);
  if (project.repos.length < 2) return refused("this project is one repository: its tickets need no repository label");
  const repo = project.repos.find((entry) => entry.key === key);
  if (repo === undefined) return refused(`project '${project.name}' has no repository '${key}' (it has ${project.repos.map((entry) => entry.key).join(", ")})`);
  const tracker = trackerFor(project, world);
  const live = await tracker.live(number);
  if (live.state !== "open") return refused(`ticket ${tracker.ref(number)} is closed`);
  const claim = live.labels.find((name) => /-wip$/i.test(name));
  if (claim !== undefined) return refused(`ticket ${tracker.ref(number)} is claimed (${claim}), and a claim says where a ticket is built: release it first`);
  const wrong = live.labels.filter((name) => !same(name, repo.label) && (/^repo:/i.test(name.trim()) || project.repos.some((entry) => same(name, entry.label))));
  const steps: Step[] = [];
  if (!live.labels.some((name) => same(name, repo.label))) {
    steps.push(labelStep(project, [repo.label], world), { does: `label ${tracker.ref(number)} ${repo.label}`, run: () => tracker.addLabels(number, [repo.label]) });
  }
  if (wrong.length > 0) steps.push({ does: `take ${wrong.join(" and ")} off ${tracker.ref(number)}`, run: () => tracker.removeLabels(number, wrong) });
  return { refusals: [], steps, notes: [], project };
}

/** Do what a plan says, in its order. A failure leaves the rest undone, and planning again finds it. */
export async function carryOut(plan: Plan, log: (line: string) => void = () => {}): Promise<void> {
  if (plan.refusals.length > 0) throw new ProjectRefusal(plan.refusals.join("; "));
  for (const step of plan.steps) {
    await step.run();
    log(step.does);
  }
}

/** One change to a project at a time, over planning and writing both. */
export async function withProjectLock<T>(root: string, env: Env, change: () => Promise<T>): Promise<T> {
  const membership = membershipOf(root, env);
  const id = membership.kind !== "none" && membership.marker !== null ? membership.marker.project : registeredProject(projectIdFor(root).path, { ...env, RALPH_PROJECT_ID: undefined });
  const lock = `${projectFilePath(id, env)}.lock`;
  mkdirSync(dirname(lock), { recursive: true });
  return withClaimLock(lock, change);
}

/* --------------------------------------------- the dashboard's list of projects */

const registryPath = (env: Env): string => `${dirname(projectFilePath("x", env))}.json`;
const LOCK_WAIT_MS = 5_000;
const LOCK_STALE_MS = 30_000;

function registryRows(env: Env): Record<string, unknown>[] {
  let text: string;
  try {
    text = readFileSync(registryPath(env), "utf8");
  } catch {
    return [];
  }
  const rows: unknown = JSON.parse(text);
  if (!Array.isArray(rows)) throw new Error(`${registryPath(env)} is not a list of projects`);
  return rows.filter(isObject);
}

const isRowOf = (row: Record<string, unknown>, path: string): boolean => typeof row.path === "string" && physical(row.path) === physical(path);

/** The id under which the dashboard lists the checkout at `path`, or null. */
function registryRow(path: string, env: Env): string | null {
  const row = registryRows(env).find((entry) => isRowOf(entry, path));
  return row === undefined ? null : String(row.id);
}

/**
 * Take one row off the dashboard's registry, by the dashboard's own rule for
 * it: read and written under `projects.json.lock`, and renamed into place
 * (`dashboard/projects.ts`, whose code the harness does not import).
 */
function dropRegistryRow(path: string, env: Env): void {
  const lock = `${registryPath(env)}.lock`;
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      closeSync(openSync(lock, "wx"));
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      try {
        if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) unlinkSync(lock);
      } catch {
        // Released in between: try again.
      }
      if (Date.now() > deadline) throw new Error(`${lock} is held by another process`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  try {
    writeJsonAtomically(registryPath(env), registryRows(env).filter((row) => !isRowOf(row, path)));
  } finally {
    rmSync(lock, { force: true });
  }
}
