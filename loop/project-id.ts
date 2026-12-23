/**
 * Which project a checkout belongs to, by id.
 *
 * Shared by the harness (a loop keys its lineup and Jav routing by it) and the
 * dashboard's project registry (which names projects by it), so the two agree
 * on what `loggd` means. Pure filesystem reads: no subprocess, no loop code
 * (`projects/project-file.ts`, which says whether the checkout is one of a
 * project's several repositories, keeps the same rule).
 */
import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { gitCommonDir, membershipOf, PROJECT_ID, ProjectUnreadableError } from "../projects/project-file";

export { PROJECT_ID };

const slug = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+|-+$/g, "") || "project";

/**
 * The project a checkout belongs to: its repo's main checkout, named by its
 * directory. A linked worktree's `.git` is a file naming its admin directory
 * under the main checkout's `.git/worktrees/`, so every worktree of a repo
 * resolves to the same project. Anything unreadable is its own project.
 */
export function projectIdFor(root: string): { id: string; path: string } {
  const path = resolve(root);
  let main = path;
  try {
    const dotGit = join(path, ".git");
    if (statSync(dotGit).isFile()) {
      const gitdir = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, "utf8"))?.[1]?.trim();
      if (gitdir !== undefined) {
        const admin = resolve(path, gitdir);
        if (basename(dirname(admin)) === "worktrees" && basename(dirname(dirname(admin))) === ".git") {
          main = dirname(dirname(dirname(admin)));
        }
      }
    }
  } catch {
    // No .git to read: the directory stands for itself.
  }
  return { id: slug(basename(main)), path: main };
}

/**
 * The project's id as a loop keys its lineup and Jav routing by it:
 * `RALPH_PROJECT_ID` when the starter names it (the dashboard's registry id),
 * else `projectIdFor`'s default — so every worktree of `~/loggd` is `loggd`.
 *
 * A checkout marked as one of a project's repositories is that project,
 * whatever its folder is called and whatever the environment says (#916): its
 * marker is the only one of the three that cannot be left over from before it
 * joined. A marker that cannot be read throws rather than fall back to the
 * folder, which would read another project's credential.
 */
export function currentProjectId(root: string, env: Record<string, string | undefined> = process.env): string {
  const membership = membershipOf(root, env);
  if (membership.kind === "member") return membership.project.id;
  if (membership.kind === "unreadable") {
    if (membership.marker === null) throw new ProjectUnreadableError(membership.reason);
    return membership.marker.project;
  }
  const named = env.RALPH_PROJECT_ID?.trim();
  if (named) {
    if (!PROJECT_ID.test(named)) {
      throw new Error(`RALPH_PROJECT_ID must be a project id (lowercase, a-z0-9 . _ -); got '${named}'`);
    }
    return named;
  }
  return projectIdFor(root).id;
}

/**
 * The id of what belongs to one repository and not to its project (#916): a
 * screenshot login is an app's, and two repositories are two apps. The home
 * repository keeps the project's id, which is what it was before it had
 * siblings; another one goes by its folder. Outside such a project the two ids
 * are the same.
 */
export function currentRepoId(root: string, env: Record<string, string | undefined> = process.env): string {
  const membership = membershipOf(root, env);
  if (membership.kind === "none" || membership.marker === null) return currentProjectId(root, env);
  const own = gitCommonDir(root);
  const isHome = own !== null && physical(own) === physical(membership.marker.homeGitDir);
  return isHome ? membership.marker.project : projectIdFor(root).id;
}

const physical = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

/**
 * The project that owned the harness's lineup and routing before either was
 * keyed by project. The one-time migrations of `models.json` and `jav.json`
 * move the old top-level loop blocks under it.
 */
export const LEGACY_PROJECT = "loggd";
