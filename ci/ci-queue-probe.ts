/**
 * The Buildkite reads behind `ci/ci-queue.ts`'s judgement: the build a pending
 * check links to, and the organization's unfinished builds. Kept apart from
 * the judging so `ci/pr-wait.ts` can import that without loading `ci/bk-log.ts`,
 * which imports `ci/pr-wait.ts` (see `ci/ci-queue.ts`).
 */
import { Buildkite, parseBuildRef, tokenFrom, type Fetcher } from "./bk-log";
import { UNFINISHED_BUILD, active, judgeQueue, type QueueProbe, type QueuedBuild } from "./ci-queue";
import type { Check } from "./pr-wait";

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
