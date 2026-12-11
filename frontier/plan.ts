/**
 * Where a project's plan lives. Not a gate: the coder's gate and triage both
 * resolve it, so it sits beside the frontier's other non-gate modules rather
 * than in `frontier-gate.ts` (#314).
 */

import { loadProjectConfig } from "../loop/project-config";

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
