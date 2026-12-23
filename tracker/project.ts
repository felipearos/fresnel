/**
 * The project's tracker, for the harness CLIs that each ran `gh issue` on
 * their own (`review/issue-spec.ts`, `loop/controls.ts`, `loop/push-notification.ts`,
 * `loop/preflight.ts`; felipearos/ralph#334).
 *
 * Those callers keep their own `gh` path on GitHub, argv for argv, because
 * their suites pin it and every live loop runs it; only a project whose
 * tickets live in Linear, Jira or another of its repositories (#924) takes the tracker. A checkout without a
 * readable config is a GitHub one, as it always was to these callers.
 */
import { spawnSync } from "node:child_process";
import { join } from "node:path";

import { RALPH_HOME } from "../loop/paths";
import { loadProjectConfig, ownIssues, projectProblem, type TrackerConfig } from "../loop/project-config";
import { currentProjectId } from "../loop/project-id";
import { createTracker } from "./index";
import { TrackerUnavailableError, type Tracker } from "./types";

/**
 * The project's tracker block, or null when the checkout has no readable config.
 *
 * Throws `TrackerUnavailableError` for one of a project's several repositories
 * when that project cannot be read (#916). Null means GitHub to every caller,
 * and that would send a Linear ticket's number to the repository's own issues.
 */
export function projectTrackerConfig(root: string): TrackerConfig | null {
  const problem = projectProblem(root);
  if (problem !== null) throw new TrackerUnavailableError(problem, "not-connected");
  try {
    return loadProjectConfig(root).tracker;
  } catch {
    return null;
  }
}

/**
 * The keyed tracker (Linear, Jira or local) of the project at `root`, or null on GitHub.
 * Throws `TrackerUnavailableError` when the project names one but this host
 * has no usable credential, which each caller reports as its own failure.
 */
export function keyedProjectTracker(root: string): Tracker | null {
  const tracker = projectTrackerConfig(root);
  if (tracker === null || tracker.kind === "github") return null;
  return createTracker(loadProjectConfig(root), { projectId: currentProjectId(root) });
}

/**
 * The tracker of the project at `root`, or null when its tickets are the
 * checkout's own GitHub issues, which a caller's own `gh issue` reaches. In a
 * project of several repositories it is never null: a bare `gh issue view 12`
 * could read another repository's issue 12 (#924). Throws as `keyedProjectTracker`.
 */
export function ticketTracker(root: string): Tracker | null {
  const tracker = projectTrackerConfig(root);
  return tracker === null || ownIssues(tracker) ? null : createTracker(loadProjectConfig(root), { projectId: currentProjectId(root) });
}

export type TrackerCliResult = { ok: true; stdout: string } | { ok: false; why: string; timedOut: boolean };

/**
 * `tracker/tracker.ts` run synchronously, for a caller whose flow is synchronous (a
 * control's `apply`, a notification). Bounded by `timeoutMs`, like the `gh`
 * call it stands in for; `input` is the stdin a `--body-file -` reads.
 */
export function runTrackerCli(root: string, args: string[], options: { timeoutMs: number; input?: string }): TrackerCliResult {
  const result = spawnSync("bun", [join(RALPH_HOME, "tracker/tracker.ts"), ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: options.timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
    ...(options.input === undefined ? {} : { input: options.input }),
  });
  const timedOut = result.error !== undefined && "code" in result.error && result.error.code === "ETIMEDOUT";
  if (result.error) return { ok: false, why: result.error.message, timedOut };
  if (result.status !== 0) {
    return { ok: false, why: (result.stderr || result.stdout || `tracker.ts exited ${result.status}`).trim(), timedOut: false };
  }
  return { ok: true, stdout: result.stdout };
}
