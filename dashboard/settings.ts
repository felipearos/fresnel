/**
 * The Settings page's read-only overview of one project (#689): its checkout,
 * its config and every worktree with who, if anyone, is using it.
 *
 * Every read degrades into the view rather than throwing: the page exists to
 * show an operator what is wrong, so a config that fails validation or a
 * worktree list git cannot produce is something to draw, not an error.
 */
import type { AgentsDeps } from "./agents";
import { samePath, type CheckoutsSnapshot, type WorktreeEntry } from "./agents-adapter";
import type { ProjectSettingsView, SettingsPrView, SettingsWorktreeView } from "./contracts";

/** How long a merged settings PR stays on the strip: its change waits for the loops to restart, which is rarely days. */
export const SETTINGS_PR_RECENT_MS = 24 * 60 * 60 * 1000;

/**
 * How long one repository's settings-PR list is reused. The overview is read
 * on open, after every proposal and at the bridge's config cadence; a minute
 * keeps that to one `gh pr list` while a PR opened elsewhere still shows soon.
 */
export const SETTINGS_PRS_TTL_MS = 60_000;

/** The settings-PR lists already asked for, by repository and base, across requests (each request builds its own deps). */
export interface SettingsPrsCache {
  now(): number;
  readonly entries: Map<string, { value: SettingsPrView[]; at: number }>;
}

const moduleSettingsPrs: SettingsPrsCache = { now: () => Date.now(), entries: new Map() };

/** The PRs the strip shows: every open one, and those merged within `SETTINGS_PR_RECENT_MS` of `nowMs`. A closed one is gone. */
export function recentSettingsPrs(prs: readonly SettingsPrView[], nowMs: number): SettingsPrView[] {
  return prs.filter((pr) => {
    if (pr.state === "open") return true;
    if (pr.state !== "merged" || pr.mergedAt === null) return false;
    const merged = Date.parse(pr.mergedAt);
    return Number.isFinite(merged) && nowMs - merged <= SETTINGS_PR_RECENT_MS;
  });
}

/** The strip's PRs for `repo`, from the cache within its TTL; null when gh cannot list them. */
async function settingsPrsOf(deps: AgentsDeps, repo: string, baseBranch: string, cache: SettingsPrsCache): Promise<SettingsPrView[] | null> {
  // A NUL cannot appear in a repo or branch name, so two keys never collide.
  const key = `${repo}\u0000${baseBranch}`;
  const hit = cache.entries.get(key);
  let prs = hit !== undefined && cache.now() - hit.at < SETTINGS_PRS_TTL_MS ? hit.value : null;
  if (prs === null) {
    const listed = await deps.agents.settingsPrs(repo, baseBranch);
    if (!listed.ok) return null;
    prs = listed.value;
    cache.entries.set(key, { value: prs, at: cache.now() });
  }
  return recentSettingsPrs(prs, cache.now());
}

/**
 * Forget the cached lists, so a proposal's own PR shows on the read that
 * follows it rather than a minute later. Every repository's: the proposal
 * route does not know which repository the config named.
 */
export function forgetSettingsPrs(cache: SettingsPrsCache = moduleSettingsPrs): void {
  cache.entries.clear();
}

/**
 * Classify one worktree.
 *
 * Reconciliation comes first because the Reconciliation page offers to clean
 * up exactly what it lists: calling one of those in-use here would contradict
 * the page that tells an operator it is safe to remove. Then ownership, decided
 * the way the dashboard attributes a loop (`identify` in adapter.ts): the loop
 * its record names, else its `loop-name`. A main checkout with no `loop-name`
 * whose record says `ralph` is ralph's (ralph.sh falls back to the roster's
 * first loop), and a name off the roster is unowned — `unattributed`, as that
 * page lists it, when the worktree holds a record. Last, liveness, with the
 * same caution as `runningIn` in `agents.ts`: a supervisor that is alive or
 * cannot be seen, loop-state's report missing included, may be running, so
 * it counts as in use; only a dead one is idle.
 *
 * `roster` is null when the config could not be read. There is then no roster
 * to check a name against, so a named worktree is judged by liveness alone
 * (claiming it unowned would invite deleting a live loop's checkout over a
 * config typo), while one with no name is still unowned.
 */
export function classifyWorktree(
  entry: WorktreeEntry,
  loopName: string | null,
  roster: readonly string[] | null,
  checkouts: CheckoutsSnapshot,
): SettingsWorktreeView {
  const report = checkouts.loops.find((candidate) => samePath(candidate.worktree, entry.path));
  const loop = report?.owner ?? loopName;
  const view = { path: entry.path, branch: entry.branch, main: entry.main, loop };
  const listed = (paths: readonly string[]): boolean => paths.some((path) => samePath(path, entry.path));
  if (listed(checkouts.orphaned)) return { ...view, use: "unowned", reconciliation: "orphaned" };
  if (listed(checkouts.prunable)) return { ...view, use: "unowned", reconciliation: "prunable" };
  if (loop === null || (roster !== null && !roster.includes(loop))) {
    const unattributed = roster !== null && report?.recorded === true;
    return { ...view, use: "unowned", reconciliation: unattributed ? "unattributed" : null };
  }
  return { ...view, use: report?.liveness === "dead" ? "idle" : "in-use", reconciliation: null };
}

/** Build the Settings overview of `project`; never throws for a failed read. */
export async function projectSettings(
  deps: AgentsDeps,
  project: { id: string; path: string; addedAt: string | null },
  prCache: SettingsPrsCache = moduleSettingsPrs,
): Promise<ProjectSettingsView> {
  const { agents } = deps;
  const [config, listed, checkouts] = await Promise.all([agents.readConfig(), agents.listWorktrees(), agents.checkouts()]);
  // After the config, whose repo it needs; a failed list is no strip, never an error.
  const settingsPrs = config.ok ? await settingsPrsOf(deps, config.value.repo, config.value.baseBranch, prCache) : null;

  let worktrees: SettingsWorktreeView[] | null = null;
  let worktreesProblem: string | null = null;
  if (!listed.ok) {
    worktreesProblem = `cannot list the project's worktrees: ${listed.why}`;
  } else if (!checkouts.ok) {
    // Without loop-state no worktree's use can be told, and a list of
    // unknowns would read as a verdict; say why instead.
    worktreesProblem = `cannot read the loops' state: ${checkouts.why}`;
  } else {
    const roster = config.ok ? config.value.loops : null;
    worktrees = listed.value.map((entry) => classifyWorktree(entry, agents.readLoopName(entry.path), roster, checkouts.value));
  }

  return {
    project: project.id,
    checkout: { path: project.path, addedAt: project.addedAt },
    worktreesDir: agents.worktreesDir(),
    worktreesDefault: !agents.worktreesDirSet(),
    defaultWorktreesDir: agents.defaultWorktreesDir(),
    config: config.ok
      ? {
          repo: config.value.repo,
          owner: config.value.owner,
          baseBranch: config.value.baseBranch,
          displayName: config.value.displayName,
          gates: config.value.gates,
          requiredChecks: config.value.requiredChecks,
          refuseFiles: config.value.refuseFiles,
          worktreeSetup: config.value.worktreeSetup,
          merge: config.value.merge,
        }
      : null,
    problems: config.ok ? [] : (config.problems ?? [config.why]),
    worktrees,
    worktreesProblem,
    settingsPrs,
  };
}
