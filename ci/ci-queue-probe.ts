/**
 * The Buildkite reads behind `ci/ci-queue.ts`'s judgement (the build a pending
 * check links to, and the organization's unfinished builds) and behind
 * `ci/ci-cancelled.ts`'s (the build a red check links to, and the other builds
 * of its commit), with the GitHub Actions reads that answer the same question for
 * an Actions check (#985). Kept apart from
 * the judging so `ci/pr-wait.ts` can import that without loading `ci/bk-log.ts`,
 * which imports `ci/pr-wait.ts` (see `ci/ci-queue.ts`).
 */
import { Buildkite, HelperError, parseBuildRef, tokenFrom, type Build, type Fetcher } from "./bk-log";
import {
  cancelledClean,
  cancelledCleanRun,
  judgeCancelled,
  judgeSuperseded,
  type CancelProbe,
  type CancelledBuild,
} from "./ci-cancelled";
import { UNFINISHED_BUILD, active, judgeQueue, type QueueProbe, type QueuedBuild } from "./ci-queue";
import { runGh, type Check, type Gh } from "./check-reading";
import { parseActionsUrl, readJobs, readRun, readRunsOf, type ActionsRun } from "./gh-actions-log";

/** The Buildkite build a pending check links to, preferring a `buildkite/*` check. */
function pendingBuild(checks: readonly Check[]): { org: string; pipeline: string; number: number } | null {
  const pending = checks.filter((check) => check.state === "pending" && check.url !== null);
  const ordered = [
    ...pending.filter((check) => check.name.startsWith("buildkite")),
    ...pending.filter((check) => !check.name.startsWith("buildkite")),
  ];
  for (const check of ordered) {
    const ref = parseBuildRef(check.url!);
    if (ref !== null && ref.org !== null && ref.pipeline !== null) {
      return { org: ref.org, pipeline: ref.pipeline, number: ref.number };
    }
  }
  return null;
}

/**
 * The probe `ci/pr-wait.ts` uses: two reads, the build and the organization's
 * unfinished builds (every pipeline on the org shares its agents). Null on
 * anything it cannot answer, never a throw.
 */
export function buildkiteQueueProbe(env: NodeJS.ProcessEnv = process.env, fetcher?: Fetcher): QueueProbe {
  return async (checks) => {
    try {
      const token = tokenFrom(env);
      const ref = pendingBuild(checks);
      if (token === null || ref === null) return null;
      const api = new Buildkite(token, fetcher);
      const build = await api.json<QueuedBuild>(
        `/organizations/${ref.org}/pipelines/${ref.pipeline}/builds/${ref.number}`,
      );
      const withPipeline: QueuedBuild = { ...build, pipeline: build.pipeline ?? { slug: ref.pipeline } };
      if (!UNFINISHED_BUILD.has(withPipeline.state) || active(withPipeline)) return null;
      const others = await api.json<QueuedBuild[]>(
        `/organizations/${ref.org}/builds?state[]=running&state[]=scheduled&per_page=50`,
      );
      return judgeQueue(withPipeline, Array.isArray(others) ? others : []);
    } catch {
      return null;
    }
  };
}

/**
 * A {@link CancelProbe} that says when it could not ask: `"unread"` is a read
 * another try may answer, where null is an answer (or a token nobody stored).
 */
export type CancelReader = (check: Check) => Promise<CancelledBuild | "unread" | null>;

/** Unreachable, cut off, throttled or down. A refused token or a missing build answers the same every time. */
const mayPass = (error: unknown): boolean =>
  error instanceof HelperError && (error.status === null || error.status === 429 || error.status >= 500);

/**
 * Whether a red check's build was cancelled with nothing failed: one read when
 * it was not, a second (the commit's other builds) when it was. Retried jobs
 * are asked for because Buildkite leaves them out by default, and a job that
 * failed before its retry was cancelled is a failure. Never a throw.
 */
export function buildkiteCancelReader(env: NodeJS.ProcessEnv = process.env, fetcher?: Fetcher): CancelReader {
  return async (check) => {
    try {
      const token = tokenFrom(env);
      const ref = check.url === null ? null : parseBuildRef(check.url);
      if (ref === null || ref.org === null || ref.pipeline === null) return null;
      if (token === null) {
        // The supervisor lists a token its secrets manager could not hand over, and reads it again.
        return (env.RALPH_ROLE_SECRETS_UNREAD ?? "").split(/\s+/).includes("RALPH_BUILDKITE_READ_TOKEN") ? "unread" : null;
      }
      const api = new Buildkite(token, fetcher);
      const builds = `/organizations/${ref.org}/pipelines/${ref.pipeline}/builds`;
      const build = await api.json<Build>(`${builds}/${ref.number}?include_retried_jobs=true`);
      if (!cancelledClean(build) || !build.commit) return null;
      const sameCommit = await api.json<Build[]>(
        `${builds}?commit=${encodeURIComponent(build.commit)}&include_retried_jobs=true&per_page=100`,
      );
      return Array.isArray(sameCommit) ? judgeCancelled(build, sameCommit) : null;
    } catch (error) {
      return mayPass(error) ? "unread" : null;
    }
  };
}

/** The reader for a caller that asks again anyway: what it could not read stays red. */
export function buildkiteCancelProbe(env: NodeJS.ProcessEnv = process.env, fetcher?: Fetcher): CancelProbe {
  const read = buildkiteCancelReader(env, fetcher);
  return async (check) => {
    const answer = await read(check);
    return answer === "unread" ? null : answer;
  };
}

/**
 * Whether a red GitHub Actions check belongs to a run that was cancelled with
 * nothing failed, and that a newer run of the same workflow at the same head
 * took the place of. Every attempt's jobs are read, as a job that failed before
 * a re-run is a failure. Null on anything it cannot answer, never a throw.
 *
 * One probe serves one wait and remembers, per check, what it learned. Keyed on
 * the check's link, which names the job: a re-run keeps the run's id but gets
 * new jobs, so its checks are asked about afresh.
 */
export function actionsCancelProbe(gh: Gh = runGh): CancelProbe {
  const clean = new Map<string, ActionsRun>();
  const answered = new Map<string, CancelledBuild>();
  return async (check) => {
    if (check.url === null) return null;
    const ref = parseActionsUrl(check.url);
    if (ref === null) return null;
    const before = answered.get(check.url);
    try {
      let run = clean.get(check.url);
      if (run === undefined) {
        run = readRun(gh, ref.repo, ref.run);
        if (!run.head_sha || !cancelledCleanRun(run, readJobs(gh, ref.repo, ref.run, "all"))) return null;
        // A run still ending may yet have a job fail, so it is read again.
        if (run.status === "completed") clean.set(check.url, run);
      }
      const answer = judgeSuperseded(run, readRunsOf(gh, ref.repo, run.head_sha!), ref.repo);
      if (answer === null || answer.replacement === null) return answer;
      answered.set(check.url, answer);
      // The caller read the checks before this read of the runs, so a run seen
      // finished for the first time may have reported in between: it counts as
      // finished from the next poll, whose checks were read after it ended.
      const known = before?.replacement?.finished === true && before.replacement.build === answer.replacement.build;
      if (known) return answer;
      return { ...answer, replacement: { build: answer.replacement.build, url: answer.replacement.url } };
    } catch {
      // One failed read does not take back that the run was superseded. The
      // wait is bounded by its deadline.
      return before ?? null;
    }
  };
}

/** The probe of the CI wait: each provider answers null for a check that is not its own. */
export function cancelProbe(env: NodeJS.ProcessEnv = process.env, fetcher?: Fetcher, gh?: Gh): CancelProbe {
  const actions = actionsCancelProbe(gh);
  const buildkite = buildkiteCancelProbe(env, fetcher);
  return async (check) => (await actions(check)) ?? (await buildkite(check));
}
