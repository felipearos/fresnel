/**
 * Was a red Buildkite check a build somebody stopped, rather than one that failed?
 *
 * Buildkite posts a cancelled build to GitHub as a legacy commit status with
 * state FAILURE, so `ci/pr-wait.ts` read it as red and the next session went
 * looking for a failure that never happened: 8 of the 152 red CI waits in one
 * project between 2026-12-07 and 2026-12-21. The status's own text ("Build #N
 * canceled by …") is no way to tell, because a build whose job FAILED and was
 * then cancelled (a newer push skips it) says the same thing: 33 of those 152
 * builds read that way. Only the build's jobs can say.
 *
 * So `ci/check-reading.ts` asks this about each red check, and the answer is never a
 * guess. A build counts as cancelled only when Buildkite says `canceled` and
 * every job in it, retried ones included, is in a state that is known not to
 * be a failure. No token, no Buildkite link, an unreadable or malformed
 * answer, or a failure in another build of the same commit: each answers null,
 * and the check stays red exactly as before this existed.
 *
 * The judging is here and pure; the reads are in `ci/ci-queue-probe.ts`, beside
 * the queued-build probe and for its reason (an import cycle with `bk-log.ts`).
 */
import type { Build } from "./bk-log";
import { UNFINISHED_BUILD } from "./ci-queue";
import type { Check } from "./check-reading";

/**
 * Job states that are no failure in a build that was stopped. `broken` is a
 * step whose condition did not hold; a step broken by a failed dependency
 * sits beside the job that failed. An allow-list, so a state this does not know is red.
 */
const NOT_FAILED = new Set(["passed", "canceled", "canceling", "broken", "skipped"]);
/** Steps that run nothing: their state says nothing about a failure. */
const NOT_A_JOB = new Set(["waiter", "manual"]);

export interface CancelledBuild {
  build: number;
  url: string | null;
  /** Another build of the same commit that has not finished: its result is the one to wait for. */
  replacement: { build: number; url: string | null } | null;
}

/** Answers for one red check; null when it cannot say the build was only cancelled. */
export type CancelProbe = (check: Check) => Promise<CancelledBuild | null>;

/** Cancelled, with no job that failed first. */
export function cancelledClean(build: Build): boolean {
  if (build.state !== "canceled" || !Array.isArray(build.jobs)) return false;
  const jobs = build.jobs.filter((job) => !NOT_A_JOB.has(job.type));
  return jobs.length > 0 && jobs.every((job) => NOT_FAILED.has(job.state));
}

/** `build` is the one the red check links to; `sameCommit` is every build of its commit. Pure. */
export function judgeCancelled(build: Build, sameCommit: readonly Build[]): CancelledBuild | null {
  if (!cancelledClean(build)) return null;
  const others = sameCommit.filter((other) => other.number !== build.number);
  const running = others.filter((other) => UNFINISHED_BUILD.has(other.state)).sort((a, b) => b.number - a.number)[0];
  const cancelled = { build: build.number, url: build.web_url ?? null };
  if (running !== undefined) {
    return { ...cancelled, replacement: { build: running.number, url: running.web_url ?? null } };
  }
  // A build of this commit that failed is a real red, whichever build's status GitHub shows.
  if (!others.every((other) => other.state === "passed" || cancelledClean(other))) return null;
  return { ...cancelled, replacement: null };
}

/** The one line the `cancelled` outcome's detail carries. */
export function describeCancelled(builds: readonly CancelledBuild[]): string {
  const named = builds.map(({ build }) => `build ${build}`).join(", ");
  return `${named} cancelled before any job failed, and no other build of this commit is running. Nothing has failed`;
}
