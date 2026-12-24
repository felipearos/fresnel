/**
 * The committed `.ralph/config.json` of a repository, asked for its clone and
 * not for one checkout of it (#926).
 *
 * A repository that is being set up has none until its setup pull request
 * merges, and its main checkout often stays behind that merge. So the main
 * checkout is asked first, then `origin`'s default branch as last fetched, then
 * the clone's other worktrees, which is where a base that is not the default
 * branch shows. A repository with none anywhere is not set up.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { CONFIG_RELATIVE_PATH } from "../loop/paths";

const inCheckout = (path: string): string | null => {
  try {
    return readFileSync(join(path, CONFIG_RELATIVE_PATH), "utf8");
  } catch {
    return null;
  }
};
const git = (path: string, ...args: string[]): string | null => {
  const ran = spawnSync("git", args, { cwd: path, encoding: "utf8", timeout: 10_000 });
  return ran.status === 0 ? ran.stdout : null;
};

/** The config's text, or null when the repository checked out at `path` is not set up. Never throws. */
export function repoConfigText(path: string): string | null {
  const own = inCheckout(path) ?? git(path, "show", `refs/remotes/origin/HEAD:${CONFIG_RELATIVE_PATH}`);
  if (own !== null) return own;
  for (const line of (git(path, "worktree", "list", "--porcelain") ?? "").split("\n")) {
    const found = line.startsWith("worktree ") ? inCheckout(line.slice("worktree ".length)) : null;
    if (found !== null) return found;
  }
  return null;
}
