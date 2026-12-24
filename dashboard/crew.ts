/**
 * Agents of a project whose roster is its own (#927): one that has, or has had,
 * several repositories. `agents.ts` is the same for a project whose one
 * repository's config is the roster.
 *
 * An agent has a worktree in every repository its role runs in, each made as
 * `agents.ts` makes one: from that repository's base branch, with its own setup
 * steps and its own labels. The roster is in the project file, so there is no
 * pull request and nothing to wait for: the harness's CLI puts the name on it,
 * or refuses in its own words, and Start applies at once.
 *
 * Everything is checked in every repository before the first change. After it, a
 * repository that fails is named and the others stand: Create checkout makes
 * what is missing, and the row says where that is.
 */
import type { AddAgentResult, AgentsView, CreateCheckoutResult, DeleteAgentResult, LoopRole, RemoveProjectResult, RepoAnswer, RerunSetupResult, RetryLabelsResult, WorktreeSetupRecord } from "./contracts";
import { samePath, type AgentProjectConfig, type AgentsAdapter, type Read } from "./agents-adapter";
import {
  baseRef,
  createLabels,
  makeWorktree,
  removeProject,
  rerunWorktreeSetup,
  runningIn,
  trackAdd,
  worktreeClash,
  type AgentsDeps,
  type ProjectRegistryWrite,
} from "./agents";
import { reposFor } from "./crew-view";

export interface CrewRepo {
  key: string;
  home: boolean;
  /** Agent dispatch over this repository's clone. */
  agents: AgentsAdapter;
  /**
   * The base branch its config has been merged into, or null while it is not set
   * up. Asked only when no checkout of it holds a config: until its first
   * worktree is made, its clone may be from before the setup.
   */
  baseBranch?: () => Promise<string | null>;
}

export interface Crew {
  /** The project's repositories, home first. */
  repos: readonly CrewRepo[];
  /** Change the project's roster, or with `dryRun` only ask whether it may be changed so. */
  roster(edit: { add: string; role: LoopRole } | { remove: string }, dryRun: boolean): Promise<{ ok: true } | { ok: false; why: string }>;
}

/** Agent dispatch for a project whose roster is its own. */
export type CrewDeps = AgentsDeps & { crew: Crew };
export const hasCrew = (deps: AgentsDeps): deps is CrewDeps => deps.crew !== undefined;

const inRepo = (deps: CrewDeps, repo: CrewRepo): AgentsDeps => ({ ...deps, agents: repo.agents });
const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const listed = (answers: readonly RepoAnswer[]): string => answers.map(({ repo, why }) => `${repo}: ${why}`).join("; ");

/** The roster as the home repository's config reads it, which is the project's. */
async function crewRoster(deps: CrewDeps): Promise<Read<AgentProjectConfig>> {
  const config = await deps.agents.readConfig({});
  return config.ok ? config : { ok: false, why: `cannot read the project config: ${config.why}` };
}

/** A repository's config, from a checkout of it or else from its base branch as fetched. */
async function repoConfig({ agents, baseBranch }: CrewRepo): Promise<Read<AgentProjectConfig>> {
  const own = await agents.readConfig({});
  if (own.ok || baseBranch === undefined) return own;
  const base = await baseBranch().catch(() => null);
  return base === null ? own : agents.readConfig({ ref: baseRef({ baseBranch: base }) });
}

/**
 * Settings of the one repository `key` (#928): agent dispatch over its clone,
 * which proposes to it and to nowhere else. Null when the project has none of
 * that name.
 */
export function repositoryDeps(deps: CrewDeps, key: string): AgentsDeps | null {
  const repo = deps.crew.repos.find((each) => each.key === key);
  if (repo === undefined) return null;
  const { crew: _crew, ...rest } = deps;
  // A read of one checkout, or at a ref, is that one's answer; only the page's own falls back.
  const readConfig: AgentsAdapter["readConfig"] = (where = {}) => (Object.keys(where).length === 0 ? repoConfig(repo) : repo.agents.readConfig(where));
  return { ...rest, agents: { ...repo.agents, readConfig } };
}

/** One repository the agent is to have a worktree in. */
interface Site {
  repo: CrewRepo;
  worktree: string;
  config: AgentProjectConfig;
  /** There already, from an add that was interrupted: kept as it is. */
  made: boolean;
}

/**
 * Where a worktree is to be made, each fetched and free. One that is not set up
 * yet is passed over and said, as its tickets wait too; anything else in the way
 * refuses the whole, with nothing made.
 */
async function sitesFor(deps: CrewDeps, name: string, role: LoopRole, keep: boolean): Promise<{ ok: true; sites: Site[]; notes: string[] } | { ok: false; why: string }> {
  const notes: string[] = [];
  const repos = reposFor(deps.crew.repos, role);
  const read = await Promise.all(
    repos.map(async (repo): Promise<{ site: Site } | { note: string } | { why: string }> => {
      const { agents } = repo;
      const config = await repoConfig(repo);
      if (!config.ok) {
        return repo.home ? { why: `cannot read the project config: ${config.why}` } : { note: `${repo.key} is not set up yet: create its checkout there once its setup pull request has merged` };
      }
      const worktree = agents.worktreeFor(name);
      const there = await agents.listWorktrees();
      if (!there.ok) return { why: `cannot list the worktrees of ${repo.key}: ${there.why}` };
      const own = there.value.filter(({ path }) => agents.readLoopName(path) === name);
      if (keep && own.length > 0) return { site: { repo, worktree: own[0]!.path, config: config.value, made: true } };
      const clash = await worktreeClash(inRepo(deps, repo), name, worktree);
      if (!clash.ok) return { why: `${repo.key}: ${clash.why}` };
      const fetched = await agents.fetch(config.value.baseBranch);
      if (!fetched.ok) return { why: `could not fetch ${baseRef(config.value)} of ${repo.key}: ${fetched.why}` };
      return { site: { repo, worktree, config: config.value, made: false } };
    }),
  );
  const refusals = read.flatMap((answer) => ("why" in answer ? [answer.why] : []));
  if (refusals.length > 0) return { ok: false, why: refusals.join("; ") };
  for (const answer of read) if ("note" in answer) notes.push(answer.note);
  return { ok: true, sites: read.flatMap((answer) => ("site" in answer ? [answer.site] : [])), notes };
}

interface Made extends RepoAnswer {
  worktree: string;
  /** The worktree exists, whatever else needs a hand. */
  exists: boolean;
  setup: WorktreeSetupRecord | null;
  labels: string | null;
}

/** Make the worktree and the labels of one site. Never throws: one repository's fault is its own. */
async function make(deps: CrewDeps, site: Site, name: string, role: LoopRole): Promise<Made> {
  const { repo, worktree, config } = site;
  const base = { repo: repo.key, worktree };
  const own = inRepo(deps, repo);
  try {
    const made = site.made ? ({ ok: true, setup: null } as const) : await makeWorktree(own, name, worktree, baseRef(config), config.worktreeSetup);
    if (!made.ok && made.stopped === "add") return { ...base, ok: false, exists: false, outcome: "failed", why: made.why, setup: null, labels: null };
    const labels = await createLabels(own, config, name, role);
    const setup = made.ok || made.stopped === "setup" ? made.setup : null;
    if (!made.ok) return { ...base, ok: false, exists: true, outcome: "incomplete", why: made.why, setup, labels };
    return { ...base, ok: true, exists: true, outcome: "created", why: `at ${worktree}`, setup, labels };
  } catch (error) {
    return { ...base, ok: false, exists: false, outcome: "failed", why: message(error), setup: null, labels: null };
  }
}

/** The answers' shared fields: each repository's part, and the first trouble of each kind. */
function report(made: readonly Made[], notes: readonly string[]): { labels: string | null; setup: WorktreeSetupRecord | null; why: string; repos: RepoAnswer[] } {
  const labels = made.flatMap((each) => (each.labels === null ? [] : [`${each.repo}: ${each.labels}`]));
  const troubled = made.filter((each) => !each.ok);
  return {
    labels: labels.length === 0 ? null : labels.join("; "),
    setup: (troubled.find((each) => each.setup !== null) ?? made.find((each) => each.setup !== null))?.setup ?? null,
    why: [listed(made), ...(labels.length === 0 ? [] : [`Its labels need a hand: ${labels.join("; ")}`]), ...notes].join(". "),
    repos: made.map(({ repo, ok, outcome, why }) => ({ repo, ok, outcome, why })),
  };
}

/** Add an agent: a worktree in every repository its role runs in, then its name on the project's roster. */
export async function addToCrew(deps: CrewDeps, request: { name: string; role?: LoopRole }): Promise<AddAgentResult> {
  const { name, role = "coder" } = request;
  const track = trackAdd(deps, name);
  try {
    const worktree = deps.agents.worktreeFor(name);
    const refused = (why: string): AddAgentResult => {
      track.step("worktree", "failed", why);
      return { name, worktree, outcome: "refused", status: null, pr: null, labels: null, setup: null, why };
    };
    const config = await crewRoster(deps);
    if (!config.ok) return refused(config.why);
    if (config.value.loops.includes(name)) return refused(`${name} is already an agent of this project; Create checkout makes a worktree it has not got`);
    const may = await deps.crew.roster({ add: name, role }, true);
    if (!may.ok) return refused(may.why);
    const found = await sitesFor(deps, name, role, true);
    if (!found.ok) return refused(found.why);

    const made = await Promise.all(found.sites.map((site) => make(deps, site, name, role)));
    const said = report(made, found.notes);
    const exists = made.filter((each) => each.exists);
    if (exists.length === 0) return refused(said.why);
    track.step("worktree", made.every((each) => each.exists) ? "done" : "failed", exists.map((each) => each.worktree).join(", "));
    const ran = made.filter((each) => each.setup !== null);
    if (ran.length === 0) track.step("setup", "skipped", "the project has no setup steps");
    else track.step("setup", ran.every((each) => each.ok) ? "done" : "failed", listed(ran.filter((each) => !each.ok)) || `passed in ${ran.map((each) => each.repo).join(", ")}`);
    track.step("labels", said.labels === null ? "done" : "failed", said.labels ?? "every label it needs is there");
    track.step("pr", "running");
    const rostered = await deps.crew.roster({ add: name, role }, false);
    track.step("pr", rostered.ok ? "done" : "failed", rostered.ok ? "on the project's roster" : rostered.why);
    const answer = { name, worktree, pr: null, labels: said.labels, setup: said.setup, repos: said.repos };
    if (!rostered.ok) return { ...answer, outcome: "pr-failed", status: null, why: `${said.why}. But ${name} is not on the project's roster: ${rostered.why}. Add it again to finish` };
    return { ...answer, outcome: "added", status: "ready", why: `${said.why}. Start applies to ${name} now` };
  } finally {
    track.finish();
  }
}

/** Give an agent the worktrees it has not got: in a repository that joined, or was set up, after the agent was added. */
export async function createCrewCheckouts(deps: CrewDeps, request: { name: string }): Promise<CreateCheckoutResult> {
  const { name } = request;
  const refused = (why: string): CreateCheckoutResult => ({ name, worktree: deps.agents.worktreeFor(name), outcome: "refused", labels: null, setup: null, why });
  const config = await crewRoster(deps);
  if (!config.ok) return refused(config.why);
  if (config.value.roster === null) return refused(`cannot read the project's roster: ${config.value.rosterWhy ?? "it could not be narrowed"}`);
  const role = config.value.roster.find((entry) => entry.name === name)?.role;
  if (role === undefined) return refused(`${name} is not an agent of this project (${config.value.loops.join(", ")}); Add agent adds one`);
  const found = await sitesFor(deps, name, role, true);
  if (!found.ok) return refused(found.why);
  const missing = found.sites.filter((site) => !site.made);
  if (missing.length === 0) return refused(found.notes.length > 0 ? found.notes.join(". ") : `${name} has a checkout in every repository it runs in`);

  const made = await Promise.all(missing.map((site) => make(deps, site, name, role)));
  const { labels, setup, why, repos } = report(made, found.notes);
  if (made.every((each) => !each.exists)) return refused(why);
  return { name, worktree: made.find((each) => each.exists)!.worktree, outcome: made.every((each) => each.ok) ? "created" : "incomplete", labels, setup, why, repos };
}

/** Create the labels an agent still lacks, in every repository its role runs in. */
export async function relabelCrew(deps: CrewDeps, request: { name: string }): Promise<RetryLabelsResult> {
  const { name } = request;
  const config = await crewRoster(deps);
  const role = config.ok ? config.value.roster?.find((entry) => entry.name === name)?.role : undefined;
  if (role === undefined) return { name, outcome: "refused", why: config.ok ? `${name} is not an agent of this project` : config.why };
  const troubles = await Promise.all(
    reposFor(deps.crew.repos, role).map(async (repo) => {
      const own = await repoConfig(repo);
      const trouble = own.ok ? await createLabels(inRepo(deps, repo), own.value, name, role) : repo.home ? own.why : null;
      return trouble === null ? [] : [`${repo.key}: ${trouble}`];
    }),
  );
  const labels = troubles.flat().join("; ");
  return labels === "" ? { name, outcome: "created", why: `${name} has every label a ${role} needs` } : { name, outcome: "failed", why: labels };
}

/** Delete an agent: its worktree in every repository, then its name off the roster. Nothing goes while any of them has work of it. */
export async function deleteFromCrew(deps: CrewDeps, request: { name: string }): Promise<DeleteAgentResult> {
  const { name } = request;
  const refused = (why: string, worktree: string | null = null): DeleteAgentResult => ({ name, worktree, outcome: "refused", pr: null, why });
  // Its supervisors and its claims, in the harness's own words, before anything is looked at here.
  const may = await deps.crew.roster({ remove: name }, true);
  if (!may.ok) return refused(may.why);

  const read = await Promise.all(
    deps.crew.repos.map(async (repo): Promise<{ repo: CrewRepo; paths: string[] } | { why: string }> => {
      const { agents, key } = repo;
      const there = await agents.listWorktrees();
      if (!there.ok) return { why: `cannot list the worktrees of ${key}: ${there.why}` };
      const own = there.value.filter(({ path }) => agents.readLoopName(path) === name);
      for (const { path, main } of own) {
        if (main) return { why: `${name} runs in the main checkout of ${key}; the dashboard never deletes a clone` };
        if (agents.setupRunning(path)) return { why: `a worktree setup is running in ${path}; delete ${name} once the setup has finished` };
        const status = await agents.status(path);
        if (!status.ok) return { why: `cannot read ${path}: ${status.why}` };
        if (status.value !== "") return { why: `${path} has changes that are in no commit; commit or discard them first` };
      }
      const paths = own.map(({ path }) => path);
      const running = paths.length === 0 ? ({ ok: true, value: [] } as const) : await runningIn(inRepo(deps, repo), paths);
      if (!running.ok) return { why: `cannot tell whether ${name}'s supervisor is running in ${key} (${running.why}), so nothing was removed` };
      if (running.value.length > 0) return { why: `${name}'s supervisor is running in ${key}, or cannot be seen; stop it before deleting its worktree` };
      return { repo, paths };
    }),
  );
  const refusals = read.flatMap((answer) => ("why" in answer ? [answer.why] : []));
  if (refusals.length > 0) return refused(refusals.join("; "));
  const targets = read.flatMap((answer) => ("paths" in answer ? answer.paths.map((path) => ({ repo: answer.repo, path })) : []));

  const repos: RepoAnswer[] = [];
  for (const { repo, path } of targets) {
    const removed = await repo.agents.removeWorktree(path);
    repos.push({ repo: repo.key, ok: removed.ok, outcome: removed.ok ? "deleted" : "refused", why: removed.ok ? `removed ${path}` : `git worktree remove refused: ${removed.why}` });
  }
  const worktree = targets[0]?.path ?? null;
  const kept = repos.filter((answer) => !answer.ok);
  if (kept.length > 0 && kept.length === repos.length) return { ...refused(listed(kept), worktree), repos };
  const answer = { name, worktree, pr: null, closedPr: null, deletedLabels: [], repos };
  if (kept.length > 0) return { ...answer, outcome: "pr-failed", why: `${listed(repos)}. ${name} stays on the project's roster until that one is gone too` };
  const off = await deps.crew.roster({ remove: name }, false);
  if (!off.ok) return { ...answer, outcome: "pr-failed", why: `${listed(repos)}. But ${name} is still on the project's roster: ${off.why}` };
  return { ...answer, outcome: "deleted", why: `${repos.length === 0 ? "it had no worktree" : listed(repos)}. ${name} is off the project's roster` };
}

/** Run the setup steps again in each of the agent's worktrees whose repository has some. */
export async function rerunCrewSetup(deps: CrewDeps, request: { name: string }): Promise<RerunSetupResult> {
  const { name } = request;
  const answers: { repo: string; result: RerunSetupResult }[] = [];
  for (const repo of deps.crew.repos) {
    const [config, there] = [await repo.agents.readConfig({}), await repo.agents.listWorktrees()];
    const has = there.ok && there.value.some(({ path }) => samePath(path, repo.agents.worktreeFor(name)) || repo.agents.readLoopName(path) === name);
    if (config.ok && config.value.worktreeSetup.length > 0 && has) answers.push({ repo: repo.key, result: await rerunWorktreeSetup(inRepo(deps, repo), { name }) });
  }
  // Nowhere to run any: home's own answer says which of the reasons it is.
  if (answers.length === 0) return rerunWorktreeSetup(deps, { name });
  const lead = answers.find(({ result }) => result.outcome !== "passed") ?? answers[0]!;
  return { ...lead.result, why: answers.map(({ repo, result }) => `${repo}: ${result.why}`).join("; ") };
}

/** The roster. No agent waits for a pull request here, so there is no card for one. */
export async function listCrew(deps: CrewDeps): Promise<AgentsView> {
  const config = await crewRoster(deps);
  const view = { project: deps.agents.project, pending: [], repos: deps.crew.repos.map(({ key, home }) => ({ key, home })) };
  if (!config.ok) return { ...view, baseBranch: null, roster: [], problem: config.why };
  const { baseBranch, roster, loops } = config.value;
  return { ...view, baseBranch, roster: roster?.map(({ name, role }) => ({ name, role })) ?? loops.map((name) => ({ name, role: null })), problem: null };
}

/** Unregister a project: refused while any of its repositories has a supervisor that runs, or cannot be seen. */
export async function removeCrewProject(deps: CrewDeps, registry: ProjectRegistryWrite): Promise<RemoveProjectResult> {
  const { project } = deps.agents;
  const refused = (why: string, running: string[] = []): RemoveProjectResult => ({ project, outcome: "refused", why, running });
  const others = deps.crew.repos.filter((repo) => !repo.home);
  const reads = await Promise.all(others.map(async (repo) => ({ repo: repo.key, running: await runningIn(inRepo(deps, repo)) })));
  for (const { repo, running } of reads) {
    if (!running.ok) return refused(`cannot tell whether supervisors are running in ${repo} (${running.why}), so ${project} stays registered`);
  }
  const running = reads.flatMap((read) => (read.running.ok ? read.running.value.map((worktree) => ({ repo: read.repo, worktree })) : []));
  if (running.length > 0) {
    return refused(`${running.length} supervisor(s) of ${project} are running or cannot be seen in ${[...new Set(running.map((each) => each.repo))].join(", ")}; stop them first`, running.map((each) => each.worktree));
  }
  return removeProject(deps, registry);
}
