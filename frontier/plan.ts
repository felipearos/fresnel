/**
 * Where a project's plan lives, and whose tickets it names. Not a gate:
 * the coder's gate and triage both resolve it, so it sits beside the frontier's
 * other non-gate modules rather than in `frontier-gate.ts` (#314).
 */

import { projectRoot } from "../loop/paths";
import { loadProjectConfig } from "../loop/project-config";
import { identityOf, type ProjectIdentity } from "./relations";

/**
 * Where the plan lives: the project's `.ralph/config.json` (`baseBranch`,
 * `plan`), or the supervisor's exports of the same. A project with no readable
 * config degrades to `main` and `.ralph/plan.md` — the gate's contract is that
 * an unreadable plan fences nothing rather than stalling; the preflight is what
 * refuses an invalid config.
 */
export function planLocation(
  env: Record<string, string | undefined> = process.env,
  root: string = process.cwd(),
): { baseBranch: string; plan: string } {
  const fromEnv = { baseBranch: env.RALPH_BASE_BRANCH?.trim(), plan: env.RALPH_PLAN?.trim() };
  if (fromEnv.baseBranch && fromEnv.plan) return { baseBranch: fromEnv.baseBranch, plan: fromEnv.plan };
  try {
    const config = loadProjectConfig(root);
    return { baseBranch: fromEnv.baseBranch || config.baseBranch, plan: fromEnv.plan || config.plan };
  } catch {
    return { baseBranch: fromEnv.baseBranch || "main", plan: fromEnv.plan || ".ralph/plan.md" };
  }
}

/**
 * Whose tickets the plan's fences name: `#n` on GitHub, `<KEY>-n` on Linear or
 * Jira (#613). Read from the config alone, so it answers before any tracker is
 * built and when the project's tracker is not connected. With no readable
 * config it is a GitHub project whose repository is not known, which reads
 * every `#n` as ours, as the gate always degraded.
 */
export function planIdentity(root: string = projectRoot()): ProjectIdentity {
  try {
    return identityOf(loadProjectConfig(root));
  } catch {
    return { kind: "github", repository: null };
  }
}
