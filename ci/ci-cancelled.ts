/**
 * Was a red check a build somebody stopped, rather than one that failed?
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
 * GitHub Actions has its own case (#985): two runs in one concurrency group, and
 * the older is cancelled for the newer. Marking a pull request ready does it at
 * an unchanged head, and the cancelled run's checks stay on that head beside the
 * new run's, before and after the new run finishes. `judgeSuperseded` says when
 * such a run may be set aside; a cancelled run with no newer one stays red.
 *
 * The judging is here and pure; the reads are in `ci/ci-queue-probe.ts`, beside
 * the queued-build probe and for its reason (an import cycle with `bk-log.ts`).
 */
import type { Build } from "./bk-log";
import { UNFINISHED_BUILD } from "./ci-queue";
import type { Check } from "./check-reading";
import type { ActionsJob, ActionsRun } from "./gh-actions-log";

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
  /**
   * Another build of the same commit whose result is the one to judge. Not
   * finished, unless `finished` is set (GitHub Actions only: the cancelled
   * run's checks stay beside the finished one's).
   */
  replacement: { build: number; url: string | null; finished?: true } | null;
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

/** Conclusions of a job, or a step, that is no failure in a run that was stopped. An allow-list, as above. */
const NOT_FAILED_CONCLUSION = new Set(["success", "skipped", "cancelled", "neutral"]);

/**
 * An Actions run that was cancelled, with no job, and no step of a cancelled
 * job, that failed first. GitHub stops the jobs one by one, so a run with a
 * cancelled job may still be ending: its unfinished jobs have not failed yet.
 */
export function cancelledCleanRun(run: ActionsRun, jobs: readonly ActionsJob[]): boolean {
  const ended = run.status === "completed";
  if (ended ? run.conclusion !== "cancelled" || jobs.length === 0 : !jobs.some((job) => job.conclusion === "cancelled")) {
    return false;
  }
  return jobs.every(
    (job) =>
      (NOT_FAILED_CONCLUSION.has(job.conclusion ?? "") || (!ended && job.status !== "completed" && job.conclusion === null)) &&
      !(job.steps ?? []).some((step) => step.conclusion === "failure"),
  );
}

/**
 * `run` is the clean cancelled run a red check links to, `sameHead` the runs of
 * its commit. Null when no newer run of its workflow took its place. Pure.
 */
export function judgeSuperseded(run: ActionsRun, sameHead: readonly ActionsRun[], repo: string): CancelledBuild | null {
  if (!run.workflow_id || !run.head_sha) return null;
  const newest = sameHead
    .filter((other) => other.workflow_id === run.workflow_id && other.head_sha === run.head_sha && other.id > run.id)
    .sort((a, b) => b.id - a.id)[0];
  if (newest === undefined) return null;
  // Spelled as the checks' own links are, so `judgeChecks` can tell which checks are this run's.
  const url = (id: number): string => `https://github.com/${repo}/actions/runs/${id}`;
  const finished = newest.status === "completed" ? { finished: true as const } : {};
  return { build: run.id, url: url(run.id), replacement: { build: newest.id, url: url(newest.id), ...finished } };
}

/** The one line the `cancelled` outcome's detail carries. */
export function describeCancelled(builds: readonly CancelledBuild[]): string {
  const named = builds.map(({ build }) => `build ${build}`).join(", ");
  return `${named} cancelled before any job failed, and no other build of this commit is running. Nothing has failed`;
}
