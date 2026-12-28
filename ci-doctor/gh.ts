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

import { classifyRateLimit, RateLimitedError, type RateLimitSignal } from "../frontier/github-rate-limit";
import { projectRoot } from "../loop/paths";
import { issuesElsewhere, loadProjectConfig, projectProblem } from "../loop/project-config";
import { gh, type CommandLimits, type GhRun } from "../tracker/command";
import type { IssueHome } from "../tracker/github";
import { inDoubt, landedComment, landedIssue, landedPull, RECENT_ISSUES } from "../tracker/look-back";

export type Gh = (args: string[], limits?: CommandLimits) => Promise<GhRun>;

/**
 * `gh` from `tracker/command.ts`, with the tickets' repository on a `gh issue`
 * command. Exported because the doctor's CLIs, both gates and
 * `loop/migration-applied.ts` run the same one.
 */
export const ticketsGh: Gh = async (args, limits = {}) => {
  let onIssues = args;
  try {
    onIssues = issueArgs(args, projectRoot());
  } catch (error) {
    // Not run at all: it could file or close another repository's issue.
    return { outcome: "failed", stdout: "", reason: error instanceof Error ? error.message : String(error), throttle: null };
  }
  return gh(onIssues, limits);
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

/** All a failed call said: its reason, then what it printed. */
export const failureText = (ran: GhRun): string => `${ran.reason ?? ""}\n${ran.stdout}`.trim();

function raise(signal: RateLimitSignal | null, message: string, args: readonly string[]): never {
  if (signal !== null) {
    throw new RateLimitedError(signal.kind, signal.retryAfterSeconds, `gh ${args[0]} ${args[1]}: ${message}`);
  }
  throw new Error(message === "" ? `gh ${args.join(" ")} failed` : message);
}

/**
 * Raise the right error for a failed `gh` whose caller words the message
 * itself, never returning.
 *
 * `args[0]` and `args[1]` lead the throttle's message because `gh issue list`
 * and `gh pr view` are throttled for different reasons and the supervisor's
 * log is where that gets read.
 */
export function throttled(message: string, args: readonly string[]): never {
  raise(classifyRateLimit(message), message, args);
}

/**
 * A `gh` call whose failure is a fault. Every read a decision depends on, and
 * every write but a comment, a new issue or a new pull request, which
 * `writeComment`, `createIssue` and `createPull` send because a second one would be a duplicate.
 */
export async function write(io: HasGh, args: string[]): Promise<GhRun> {
  const ran = await io.gh(args);
  if (ran.outcome === "ok") return ran;
  raise(ran.throttle, failureText(ran), args);
}

/**
 * Sends one write, once. When this side ended it, reads `look` once and lets
 * `landed` find the write in the answer (null: not there).
 *
 * Not there or not readable throws the doubt as a plain Error, even when the
 * look itself was throttled: a throttle is waited out and retried, and the
 * retry would send the write again (#1251).
 */
async function writeOnce<T>(
  io: HasGh,
  args: string[],
  look: string[],
  landed: (answer: unknown, since: number) => T | null,
): Promise<{ ran: GhRun } | { found: T }> {
  // Taken before the write, so whatever it made is never older than this.
  const since = Date.now();
  const ran = await io.gh(args);
  if (ran.outcome === "ok") return { ran };
  if (ran.outcome === "failed") raise(ran.throttle, failureText(ran), args);
  let saw: "missing" | "unread" = "unread";
  try {
    const read = await io.gh(look);
    if (read.outcome === "ok") {
      const found = landed(JSON.parse(read.stdout), since);
      if (found !== null) return { found };
      saw = "missing";
    }
  } catch {
    // An answer that is not the JSON asked for says nothing about the write.
  }
  throw new Error(inDoubt(ran.reason ?? "", saw));
}

/** Comments on an issue or a pull request. A comment that timed out but landed is a success. */
export async function writeComment(io: HasGh, target: "issue" | "pr", number: number, body: string): Promise<void> {
  await writeOnce(
    io,
    [target, "comment", String(number), "--body", body],
    [target, "view", String(number), "--json", "comments"],
    (answer, since) =>
      landedComment((answer as { comments: { body: string; createdAt?: string }[] }).comments, body, since) ? true : null,
  );
}

/** `gh issue create` prints the new issue's URL; the number is its last segment. `triage/apply.ts` has the other copy of this parse. */
export function issueNumberOf(stdout: string): number | null {
  const match = /\/(\d+)\s*$/.exec(stdout.trim());
  return match === null ? null : Number(match[1]);
}

/**
 * Runs an `issue create` and returns the new issue's number. `marker` is text
 * only this issue's body carries, which is how one that timed out is found.
 */
export async function createIssue(io: HasGh, args: string[], marker: string): Promise<number> {
  const sent = await writeOnce(
    io,
    args,
    // The plain list, not `--search`: the search index lags a write by seconds
    // to minutes, and would say a landed issue is missing.
    ["issue", "list", "--state", "all", "--limit", String(RECENT_ISSUES), "--json", "number,body,createdAt"],
    (answer, since) =>
      landedIssue(answer as { number: number; body: string; createdAt?: string }[], marker, since)?.number ?? null,
  );
  if ("found" in sent) return sent.found;
  const number = issueNumberOf(sent.ran.stdout);
  if (number === null) throw new Error(`could not read the new issue number from ${sent.ran.stdout.trim()}`);
  return number;
}

/** `https://github.com/o/r/pull/41` → 41. Anchored on `/pull/` rather than reusing `issueNumberOf`, so an issue URL can never be read as a pull request. */
function prNumberOf(stdout: string): number | null {
  const match = /\/pull\/(\d+)/.exec(stdout.trim());
  return match === null ? null : Number(match[1]);
}

/**
 * Runs a `pr create` for `branch` and returns the new pull request's number.
 * One that timed out is found by its branch, which only this write uses.
 */
export async function createPull(io: HasGh, args: string[], branch: string): Promise<number> {
  const sent = await writeOnce(
    io,
    args,
    ["pr", "list", "--head", branch, "--state", "all", "--limit", "5", "--json", "number,createdAt"],
    (answer, since) => landedPull(answer as { number: number; createdAt?: string }[], since)?.number ?? null,
  );
  if ("found" in sent) return sent.found;
  const number = prNumberOf(sent.ran.stdout);
  if (number === null) throw new Error(`could not read the new pull request number from ${sent.ran.stdout.trim()}`);
  return number;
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
export async function tried(io: HasGh, args: string[]): Promise<GhRun | null> {
  const ran = await io.gh(args);
  if (ran.outcome === "ok") return ran;
  if (ran.throttle !== null) raise(ran.throttle, failureText(ran), args);
  return null;
}
