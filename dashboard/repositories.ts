/**
 * A project of several repositories, as the dashboard reads one (#925): which
 * repositories a registered checkout's project has, and their backlogs joined
 * into the one the page draws.
 *
 * The project file and its marker are the harness's (`projects/project-file.ts`).
 * This reads them itself, as the dashboard imports none of its code, and only
 * for what is shown: `contract-parity.test.ts` holds the two together. A
 * checkout with no marker is a project of one, and nothing here applies to it.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

import type { FrontierRead, FrontierTicket, FrontierTreeNode, FrontierView, RepositoryView } from "./contracts";

type Env = Record<string, string | undefined>;

export interface ProjectRepository {
  key: string;
  path: string;
  slug: string;
  /** The label that sends a ticket to it. */
  label: string;
  home: boolean;
}

export interface ProjectFileView {
  id: string;
  name: string;
  /** Home first, then as the file lists them. */
  repos: ProjectRepository[];
  /** The agents that build tickets, by name: the roles that need no config block of their own. */
  coders: string[];
  /** The roster is the project's own, not its one repository's config's: `projects.ts add-loop` changes it (#927). */
  ownRoster: boolean;
  /** The tracker is the project's own too, not its one repository's config's: `projects.ts tracker` changes it (#928). */
  ownTracker: boolean;
  /** The repository whose GitHub issues the tickets are, when the project says (#924): a link to an issue counts only there. */
  issueRepo: string | null;
  /** The most open pull requests its loops may have, or null for no cap (#928). */
  cap: number | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

function readJson(path: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    return isRecord(value) && value.version === 1 ? value : null;
  } catch {
    return null;
  }
}

/** The project file's place under the host's config home. */
const projectFilePath = (project: string, env: Env): string =>
  join(env.XDG_CONFIG_HOME?.trim() || join(env.HOME?.trim() || homedir(), ".config"), "ralph", "projects", `${project}.json`);

function markerIn(gitDir: string): (Record<string, unknown> & { project: string }) | null {
  const marker = existsSync(join(gitDir, "ralph-project.json")) ? readJson(join(gitDir, "ralph-project.json")) : null;
  return marker === null || !isText(marker.project) || !/^[a-z0-9][a-z0-9._-]*$/.test(marker.project) ? null : { ...marker, project: marker.project };
}

/** The file the clone's project is kept in, for whoever keeps a read of it; null in a project with none. */
export function projectFilePathOf(gitDir: string | null, env: Env = process.env): string | null {
  const marker = gitDir === null ? null : markerIn(gitDir);
  return marker === null ? null : projectFilePath(marker.project, env);
}

/**
 * The project the clone with git common directory `gitDir` belongs to, or null:
 * for a project with no file, and for one that cannot be read, which its loops'
 * gates and the frontier's own error say better than this could.
 */
export function projectFileOf(gitDir: string | null, env: Env = process.env): ProjectFileView | null {
  if (gitDir === null) return null;
  const marker = markerIn(gitDir);
  if (marker === null) return null;
  const file = readJson(projectFilePath(marker.project, env));
  if (file === null || file.id !== marker.project || !isText(file.name) || !Array.isArray(file.repos)) return null;
  const repos = file.repos.flatMap((repo: unknown): ProjectRepository[] =>
    isRecord(repo) && isText(repo.key) && isText(repo.path) && isAbsolute(repo.path) && isText(repo.slug)
      ? [{ key: repo.key, path: repo.path, slug: repo.slug, label: isText(repo.label) ? repo.label : `repo:${repo.key}`, home: repo.key === file.home }]
      : [],
  );
  if (repos.length !== file.repos.length || !repos.some((repo) => repo.home) || !repos.some((repo) => repo.key === marker.repo)) return null;
  const coders = (Array.isArray(file.loops) ? file.loops : []).flatMap((loop: unknown) =>
    isText(loop) ? [loop] : isRecord(loop) && isText(loop.name) && (loop.role === undefined || loop.role === "coder") ? [loop.name] : [],
  );
  return {
    id: marker.project,
    name: file.name,
    repos: repos.sort((a, b) => Number(b.home) - Number(a.home)),
    coders,
    ownRoster: file.loops !== undefined,
    ownTracker: file.tracker !== undefined,
    issueRepo: isRecord(file.tracker) && file.tracker.kind === "github" && isText(file.tracker.repo) ? file.tracker.repo : null,
    cap: typeof file.maxOpenPullRequests === "number" ? file.maxOpenPullRequests : null,
  };
}

export interface RepositoryRead {
  repo: ProjectRepository & { url: string | null };
  read: FrontierRead;
}

/** One view per repository, each by the repository's own report. */
type Part = { key: string; view: FrontierView };

/**
 * One row per ticket. Every report counts the whole backlog, so a ticket can be
 * in several, and the one that knows its claim, park and branch is the report
 * of the repository that builds it. One nobody can place is the first's: home's.
 */
function rows<T extends FrontierTicket>(parts: readonly Part[], of: (view: FrontierView) => readonly T[]): T[] {
  const kept = new Map<number, T>();
  for (const { key, view } of parts) {
    for (const row of of(view)) if (!kept.has(row.number) || row.repo === key) kept.set(row.number, row);
  }
  return [...kept.values()].sort((a, b) => a.number - b.number);
}

function nodesOf(view: FrontierView): Map<number, FrontierTreeNode> {
  const nodes = new Map<number, FrontierTreeNode>();
  const walk = (node: FrontierTreeNode): void => {
    nodes.set(node.number, node);
    node.children.forEach(walk);
  };
  for (const group of view.tree) group.roots.forEach(walk);
  return nodes;
}

/** The first report's tree, which holds every ticket, with each one's standing taken from its own repository's. */
function joinTrees(parts: readonly Part[]): FrontierView["tree"] {
  const nodes = new Map(parts.map(({ key, view }) => [key, nodesOf(view)]));
  const joined = (node: FrontierTreeNode): FrontierTreeNode => {
    const own = node.repo === undefined ? undefined : nodes.get(node.repo)?.get(node.number);
    const children = node.children.map(joined);
    if (own === undefined) return { ...node, children };
    const { state, stuck, detail, heldBy, frees, human } = own;
    return { ...node, state, stuck, detail, heldBy, frees, human, children };
  };
  return parts[0]!.view.tree.map((group) => ({ ...group, roots: group.roots.map(joined) }));
}

function joinViews(parts: readonly Part[]): FrontierView {
  const first = parts[0]!.view;
  // Every repository's report counts the whole project, so one that could is enough.
  const counts = parts.flatMap(({ view }) => (view.cap === undefined ? [] : [view.cap]));
  const cap = counts.find((each) => !("unread" in each)) ?? counts[0];
  return {
    ...(cap === undefined ? {} : { cap }),
    // Each repository offers its own tickets, so no group is in two reports.
    ready: parts.flatMap(({ view }) => view.ready),
    occupied: rows(parts, (view) => view.occupied),
    specs: rows(parts, (view) => view.specs),
    inFlight: rows(parts, (view) => view.inFlight),
    blocked: rows(parts, (view) => view.blocked),
    gates: rows(parts, (view) => view.gates),
    stuck: rows(parts, (view) => view.stuck),
    tree: joinTrees(parts),
    stuckReasons: rows(parts, (view) => view.stuckReasons),
    untriaged: rows(parts, (view) => view.untriaged),
    // The triager is home's, and so is its intake.
    triage: first.triage,
    human: rows(parts, (view) => view.human),
    dropped: rows(parts, (view) => view.dropped),
  };
}

/** Which repository builds each ticket the backlog draws, for those whose label says. */
function repoByTicket(view: FrontierView): Map<number, string> {
  const repos = new Map<number, string>();
  for (const [number, node] of nodesOf(view)) if (node.repo !== undefined) repos.set(number, node.repo);
  for (const ticket of view.inFlight) if (ticket.repo !== undefined) repos.set(ticket.number, ticket.repo);
  return repos;
}

/** The repositories' backlogs as one. `reads` is home first. One that could not be read is named, and costs only its own part. */
export function joinFrontiers(reads: readonly RepositoryRead[]): FrontierRead {
  const readable = reads.filter(({ read }) => read.view !== null);
  const repos = reads.map(({ repo: { key, slug, home, url }, read }): RepositoryView => ({
    key,
    slug,
    home,
    url,
    problem: read.view === null ? (read.problem ?? "no reason was reported") : read.failedAt != null ? (read.problem ?? "no reason was reported") : null,
    staleSince: read.view !== null && read.failedAt != null ? read.readAt : null,
  }));
  const named = (problem: (read: FrontierRead) => string | null | undefined): string | null => {
    const said = reads.flatMap(({ repo, read }) => (problem(read) ? [`${repo.key}: ${problem(read)}`] : []));
    return said.length === 0 ? null : said.join("; ");
  };
  const tagged = <T extends { repo?: string }>(list: (read: FrontierRead) => readonly T[] | null | undefined): T[] | null => {
    const lists = reads.flatMap(({ repo, read }) => (list(read) == null ? [] : [list(read)!.map((row) => (repo.home ? row : { ...row, repo: repo.key }))]));
    return lists.length === 0 ? null : lists.flat();
  };
  const view = readable.length === 0 ? null : joinViews(readable.map(({ repo, read }) => ({ key: repo.key, view: read.view! })));
  // Every repository's report may match a pull request of its own to the same
  // ticket number, and only the one in the ticket's own repository builds it.
  const builtIn = view === null ? new Map<number, string>() : repoByTicket(view);
  const home = reads.find(({ repo }) => repo.home)?.repo.key;
  const trails = reads.flatMap(({ read }) => read.trails ?? []);
  return {
    readAt: (readable.length > 0 ? readable : reads).map(({ read }) => read.readAt).sort()[0]!,
    view,
    problem: readable.length === 0 ? named((read) => read.problem) : null,
    failedAt: null,
    prs: tagged((read) => read.prs)?.filter((pull) => (builtIn.get(pull.issue) ?? pull.repo ?? home) === (pull.repo ?? home)) ?? null,
    pulls: tagged((read) => read.pulls)?.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "")) ?? null,
    pullsProblem: named((read) => read.pullsProblem),
    ...(reads.some(({ read }) => read.trails != null) ? { trails } : {}),
    repos,
  };
}
