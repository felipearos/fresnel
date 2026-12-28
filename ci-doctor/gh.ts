/**
 * The one `gh` wrapper the ci-doctor's modules share.
 *
 * Three callers had grown byte-identical copies of the same ten lines, and
 * `ci-doctor/unpark.ts` left the instruction that produced this file: *"a third
 * caller should lift both into a shared `ci-doctor/gh.ts` rather than make a
 * third copy."* `ci-doctor/revert.ts` was the third caller.
 *
 * What the copies agreed on, and what matters enough to have one home:
 *
 * - **A throttle is time, not a fault.** It is raised as the frontier's own
 *   `RateLimitedError`, never a local class, because `isRateLimited()` is what
 *   every other caller tests with and a parallel class reads as a plain fault
 *   to all of them. The CLIs turn it into `RATE_LIMITED_EXIT`, which the
 *   supervisor waits out instead of stopping for a human.
 * - **Anything else is a throw**, so a decision is never made from a half-read
 *   answer. Where a caller would rather degrade than fail — a comment it could
 *   not check for, a number it was handed that no longer resolves — it asks
 *   with `tried()` instead and decides for itself.
 */

import { classifyRateLimit, RateLimitedError } from "../frontier/github-rate-limit";
import { boundedRun } from "../loop/bounded-run";
import { projectRoot } from "../loop/paths";
import { issuesElsewhere, loadProjectConfig, projectProblem } from "../loop/project-config";
import { COMMAND_TIMEOUT_MS, stoppedMessage, type CommandLimits } from "../tracker/command";
import type { IssueHome } from "../tracker/github";

/** One command's outcome. Failure is "could not tell", never an exception. */
export interface Ran {
  ok: boolean;
  stdout: string;
  stderr: string;
}

export type Gh = (args: string[]) => Promise<Ran>;

/**
 * The real `gh`, ended after two minutes when it does not answer (#1250). The
 * 32 MB `boundedRun` lets it print is not generosity: a registry search asks
 * for fifty issue bodies at once.
 *
 * Exported because the doctor's CLIs run the same `gh` — `ci-doctor/unpark.ts`
 * imports it rather than keeping a third copy of these six lines.
 */
export const ghRunner = async (
  args: string[],
  { timeoutMs = COMMAND_TIMEOUT_MS, graceMs }: CommandLimits = {},
): Promise<Ran> => {
  let onIssues = args;
  try {
    onIssues = issueArgs(args, projectRoot());
  } catch (error) {
    // Not run at all: it could file or close another repository's issue.
    return { ok: false, stdout: "", stderr: error instanceof Error ? error.message : String(error) };
  }
  const { stdout, stderr, end } = await boundedRun("gh", onIssues, { timeoutMs, graceMs });
  if (end.how === "timed-out" || end.how === "printed-too-much") {
    // None of the partial output: `stoppedMessage` says why.
    return { ok: false, stdout: "", stderr: stoppedMessage("gh", onIssues, end) };
  }
  if (end.how === "not-started") return { ok: false, stdout, stderr: end.message };
  return { ok: end.code === 0, stdout, stderr };
};

/**
 * `args` with the repository whose issues the tickets are, on a `gh issue`
 * command in a checkout that is not it (#924). The doctor writes its cases
 * where every loop of the project looks for work, never in the issues of the
 * repository whose CI it watches. Throws while the project cannot be read.
 */
export function issueArgs(args: string[], root: string): string[] {
  if (args[0] !== "issue") return args;
  const problem = projectProblem(root);
  if (problem !== null) throw new Error(problem);
  const elsewhere = ticketHome(root);
  return elsewhere === null ? args : [...args, "--repo", elsewhere.issues];
}

/** Whose issues the tickets are and whose pull requests the numbers are, or null where both are this checkout's (#924). */
export function ticketHome(root: string): IssueHome | null {
  try {
    const config = loadProjectConfig(root);
    const issues = issuesElsewhere(config);
    return issues === null ? null : { issues, pulls: config.repo };
  } catch {
    return null; // No readable config: the checkout's own, as it always was.
  }
}

/** Whatever is holding a `gh`: the modules pass their own io objects. */
export type HasGh = { gh: Gh };

/**
 * Raise the right error for a failed `gh`, never returning.
 *
 * `args[0]` and `args[1]` lead the throttle's message because `gh issue list`
 * and `gh pr view` are throttled for different reasons and the supervisor's
 * log is where that gets read.
 */
export function throttled(message: string, args: readonly string[]): never {
  const signal = classifyRateLimit(message);
  if (signal !== null) {
    throw new RateLimitedError(signal.kind, signal.retryAfterSeconds, `gh ${args[0]} ${args[1]}: ${message}`);
  }
  throw new Error(message === "" ? `gh ${args.join(" ")} failed` : message);
}

/** A `gh` call whose failure is a fault. Every write, and every read a decision depends on. */
export async function write(io: HasGh, args: string[]): Promise<Ran> {
  const ran = await io.gh(args);
  if (ran.ok) return ran;
  throttled(`${ran.stderr}\n${ran.stdout}`.trim(), args);
}

/**
 * A `gh` call the caller would rather degrade on than fail.
 *
 * A throttle still throws — it is the one failure that is about time rather
 * than about the answer, and swallowing it would spend the doctor's budget
 * silently. Everything else comes back as `null`, which the caller reads as
 * "cannot tell". That is the line `ci-doctor/case-issue.ts:201-217` draws for
 * an issue number a cache remembers and GitHub will not resolve: not a verdict
 * on the case.
 */
export async function tried(io: HasGh, args: string[]): Promise<Ran | null> {
  const ran = await io.gh(args);
  if (ran.ok) return ran;
  const message = `${ran.stderr}\n${ran.stdout}`.trim();
  if (classifyRateLimit(message) !== null) throttled(message, args);
  return null;
}
