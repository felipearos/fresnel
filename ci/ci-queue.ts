/**
 * Is a pending CI build waiting for an agent, rather than running?
 *
 * `ci/pr-wait.ts` asks this once, when a CI wait reaches its deadline with the
 * required checks still pending. Before it did, that ending was `timeout`, and
 * a timeout says only "nothing failed yet". On the host the loops share, three
 * agent slots serve every loop's build, and pipeline concurrency groups
 * serialise the long steps on top of that, so a pushed head regularly sat
 * behind other builds for the whole budget. PR #2781 spent four of six wait
 * rounds that way on 2026-10-22, and each resumed session re-derived the same
 * answer from `docker logs buildkite-agent` before handing off (the learning
 * `ci-wait-times-out-behind-host-build-queue`). This reads the answer once,
 * from the Buildkite API, so the outcome can say `queued` and name the builds
 * ahead.
 *
 * The judging is here, pure and with type-only imports, because `ci/pr-wait.ts`
 * imports it and `ci/bk-log.ts` imports `ci/pr-wait.ts`: the reads that need the
 * Buildkite client live in `ci/ci-queue-probe.ts`, which `ci/pr-wait.ts` loads only
 * when it runs as the supervisor's CLI.
 *
 * Buildkite only, for now: the build is found through the pending check's
 * link (`buildkite.com/<org>/<pipeline>/builds/<n>`), which also names the
 * organization, so nothing needs configuring beyond the read token the
 * supervisor already exports (`RALPH_BUILDKITE_READ_TOKEN`, `read_builds`).
 *
 * Never throws and never guesses. No token, no Buildkite link, an unreadable
 * API, a finished build or a build with a job that is running: each answers
 * null, and the wait reports `timeout` exactly as it did before this existed.
 */
import type { Build, Job } from "./bk-log";
import type { Check } from "./check-reading";

/** Job states in which an agent holds the job: the build is being worked on. */
const ACTIVE = new Set(["assigned", "accepted", "running", "canceling", "timing_out"]);
/** Job states that wait for an agent slot (`scheduled`) or a concurrency group (`limiting`, `limited`). */
const WAITING = new Set(["scheduled", "limiting", "limited"]);
export const UNFINISHED_BUILD = new Set(["scheduled", "running", "creating", "started"]);

/** How many builds ahead the detail names; the rest are counted. */
export const AHEAD_LIMIT = 6;

export interface QueuedBuild extends Build {
  created_at?: string | null;
  pipeline?: { slug?: string | null } | null;
}

export interface Ahead {
  number: number;
  pipeline: string | null;
  branch: string | null;
  /** `running`: an agent holds one of its jobs. `waiting`: queued too, and earlier. */
  holds: "running" | "waiting";
  url: string | null;
}

export interface QueueReport {
  build: number;
  url: string | null;
  /** The build's script jobs still waiting, by state. */
  waiting: Record<string, number>;
  ahead: Ahead[];
}

const scripts = (build: Build): Job[] => (build.jobs ?? []).filter((job) => job.type === "script");

export const active = (build: Build): boolean => scripts(build).some((job) => ACTIVE.has(job.state));

/**
 * Whether `build` is queued, and behind which builds. Pure; the test table is
 * the contract. Queued means unfinished, no script job held by an agent, and
 * at least one script job waiting for a slot or a concurrency group. A build
 * held on a manual block step or a waiter is not queued: no agent would start it.
 */
export function judgeQueue(build: QueuedBuild, others: readonly QueuedBuild[]): QueueReport | null {
  if (!UNFINISHED_BUILD.has(build.state)) return null;
  if (active(build)) return null;
  const waiting: Record<string, number> = {};
  for (const job of scripts(build)) {
    if (WAITING.has(job.state)) waiting[job.state] = (waiting[job.state] ?? 0) + 1;
  }
  if (Object.keys(waiting).length === 0) return null;
  const mine = Date.parse(build.created_at ?? "");
  const same = (other: QueuedBuild): boolean =>
    other.number === build.number && (other.pipeline?.slug ?? null) === (build.pipeline?.slug ?? null);
  const ahead: Ahead[] = [];
  for (const other of others) {
    if (same(other) || !UNFINISHED_BUILD.has(other.state)) continue;
    const holds = active(other) ? "running" : "waiting";
    // A waiting build is ahead only when it is earlier and on this pipeline: a
    // later one is behind, and another pipeline's may wait on agents of its
    // own (a build `scheduled` for two weeks on an unserved queue is no rival).
    const earlier = Number.isFinite(mine) && Date.parse(other.created_at ?? "") < mine;
    const samePipeline = (other.pipeline?.slug ?? null) === (build.pipeline?.slug ?? null);
    if (holds === "waiting" && !(earlier && samePipeline)) continue;
    ahead.push({
      number: other.number,
      pipeline: other.pipeline?.slug ?? null,
      branch: other.branch ?? null,
      holds,
      url: other.web_url ?? null,
    });
  }
  ahead.sort((a, b) => (a.holds === b.holds ? a.number - b.number : a.holds === "running" ? -1 : 1));
  return { build: build.number, url: build.web_url ?? null, waiting, ahead };
}

/** The one line the outcome's detail carries. */
export function describeQueue(report: QueueReport, waitedSeconds: number): string {
  const states = Object.entries(report.waiting)
    .map(([state, count]) => `${count} ${state}`)
    .join(", ");
  const named = report.ahead
    .slice(0, AHEAD_LIMIT)
    .map((build) => `${build.number}${build.branch ? ` (${build.branch}, ${build.holds})` : ` (${build.holds})`}`);
  const more = report.ahead.length > AHEAD_LIMIT ? `, and ${report.ahead.length - AHEAD_LIMIT} more` : "";
  const behind = named.length > 0 ? `; ahead of it: ${named.join(", ")}${more}` : "; no other build is running";
  return (
    `build ${report.build} has no running job after ${waitedSeconds}s — waiting for an agent or a concurrency group ` +
    `(${states})${behind}. Nothing has failed`
  );
}

export type QueueProbe = (checks: readonly Check[]) => Promise<QueueReport | null>;
