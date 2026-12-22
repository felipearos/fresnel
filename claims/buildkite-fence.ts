#!/usr/bin/env bun
/**
 * The host lease's CI fence: pause this project's Buildkite agents while a
 * lease drains and holds, so the host can actually go quiet.
 *
 * Why it exists: fresnel #90. On 2026-12-01 a loggd coder asked for the host
 * to run a `taskset -c 0-3` jest before/after measurement (loggd #3863). The
 * lease held every other loop before its next turn and then waited 5400 s for
 * "no required check pending", and that never happened: Mergify's merge
 * queue kept batching PRs that were approved before the drain began (#4107,
 * then #4108 mid-drain), and every batch and every merge to `main` started
 * another ~45 min build. Nothing a loop does starts those builds, so holding
 * loops could never drain them. Only the agents can stop taking jobs.
 *
 * So, when the project names its agents' queues (`hostLease.buildkite` in
 * `.ralph/config.json`) and the supervisor was handed a token that can pause
 * agents (`RALPH_HOST_LEASE_BUILDKITE_TOKEN`, read_agents + write_agents and
 * nothing else), the lease:
 *
 *   1. holds the other loops and waits until none is inside a model turn, with
 *      the agents still taking jobs: the lease cannot be granted before that,
 *      so pausing them earlier only leaves CI idle (#649);
 *   2. waits, still inside the drain's deadline, while a merge-queue build of
 *      the project is unfinished (#660). Paused agents cannot start its
 *      remaining jobs, but Mergify's `checks_timeout` keeps counting, so the
 *      pull request was dequeued though nothing had failed. The build is read
 *      from GitHub, since the token may not read builds. No wait when every
 *      agent is already paused: the build could not run anyway;
 *   3. pauses every connected agent tagged with one of those queues, with a
 *      Buildkite-side timeout so a supervisor that dies never leaves CI
 *      paused (the agent resumes on its own);
 *   4. drains on the AGENTS, not the checks: done when none of them is running
 *      a job. Jobs that arrive meanwhile wait in Buildkite's queue — their
 *      checks stay pending, which is why the check read cannot be the test
 *      once the agents are paused;
 *   5. resumes only the agents IT paused when the lease ends. One an operator
 *      had already paused stays paused.
 *
 * Every failure degrades to the lease as it was: a pause that does not take
 * on every agent resumes the ones it did and the drain reads the checks as
 * before (house rule 1, no stuck loop).
 *
 *   bun claims/buildkite-fence.ts --check-token   is the token exactly read_agents + write_agents?
 */

import { CHECK_UNREACHABLE_EXIT, isOutageStatus, isSendable, UNSENDABLE } from "../secrets/check-exit";

const API = "https://api.buildkite.com/v2";
const REQUEST_TIMEOUT_MS = 30_000;
/** Buildkite's ceiling on `timeout_in_minutes` (seven days). */
export const MAX_PAUSE_MINUTES = 10_080;
/** The scopes the token must carry, and the only ones it may. */
export const FENCE_SCOPES = ["read_agents", "write_agents"] as const;

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

export interface FenceConfig {
  token: string;
  org: string;
  /** Queue tags (`queue=<name>` in an agent's meta-data) whose agents are fenced. */
  queues: readonly string[];
}

/** What the lease remembers between `acquire` and `release`, in its store. */
export interface FenceHold {
  /** Every agent the drain watches: the ones it paused and any already paused. */
  agents: string[];
  /** The ones THIS lease paused, and so the only ones it resumes. */
  paused: string[];
}

export interface FenceRead { busy: boolean; detail: string }

export interface Fence {
  /**
   * Is any connected agent on the queues not paused? A failed read is true, and
   * it never throws. The lease waits for a merge-queue build only on a yes
   * (#660): with every agent already paused, by a lease whose supervisor died
   * or by an operator, that build cannot run and the wait would burn the drain.
   */
  takingJobs(): Promise<boolean>;
  /** Pause the queues' agents. A string is why it could not, after undoing any part that took. */
  pause(note: string, minutes: number): Promise<FenceHold | string>;
  /** Is any of these agents running a job? A failed read is busy. */
  busy(agents: readonly string[]): Promise<FenceRead>;
  /** Resume these agents. Returns one line per agent it could not resume. */
  resume(agents: readonly string[]): Promise<string[]>;
}

interface Agent {
  id: string;
  name?: string;
  connection_state?: string;
  /** On the live record though not in the API reference (checked 2026-12-02). */
  paused?: boolean;
  meta_data?: string[];
  job?: { id?: string; state?: string; name?: string } | null;
}

/** The fence's settings off the environment, or null when the project has not opted in. */
export function fenceConfigFrom(env: NodeJS.ProcessEnv): FenceConfig | null {
  const token = env.RALPH_HOST_LEASE_BUILDKITE_TOKEN?.trim();
  const org = env.RALPH_HOST_LEASE_BUILDKITE_ORG?.trim();
  const queues = (env.RALPH_HOST_LEASE_BUILDKITE_QUEUES ?? "").split(/\s+/).filter(Boolean);
  return token && org && queues.length > 0 ? { token, org, queues } : null;
}

/**
 * The pause's Buildkite-side timeout: the whole drain plus the whole grant,
 * plus an hour for the granted turn itself to finish, capped at Buildkite's
 * limit. Past it the agents resume even if nothing released them.
 */
export function pauseMinutes(drainSeconds: number, grantSeconds: number): number {
  return Math.min(MAX_PAUSE_MINUTES, Math.ceil((drainSeconds + grantSeconds) / 60) + 60);
}

const onQueue = (agent: Agent, queues: readonly string[]): boolean =>
  (agent.meta_data ?? []).some((tag) => queues.some((queue) => tag === `queue=${queue}`));

/** A job that is still holding the agent. A finished one can linger on the record for a moment. */
const runningJob = (agent: Agent): string | null => {
  const job = agent.job;
  if (!job) return null;
  if (job.state && ["finished", "canceled", "timed_out", "skipped", "expired", "broken"].includes(job.state)) return null;
  return job.name ?? job.id ?? "a job";
};

export function buildkiteFence(config: FenceConfig, fetcher: Fetcher = fetch): Fence {
  const org = encodeURIComponent(config.org);
  const call = async (path: string, init: RequestInit = {}): Promise<Response> =>
    fetcher(`${API}/organizations/${org}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json", Accept: "application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  const failure = async (response: Response, what: string): Promise<string> => {
    let message = "";
    try { message = ((await response.json()) as { message?: string }).message ?? ""; } catch { /* the status says enough */ }
    return `Buildkite ${response.status} on ${what}${message ? `: ${message}` : ""}`;
  };

  /** The connected agents on the fenced queues. At most five pages: a host's agents are a handful. */
  const listAgents = async (): Promise<Agent[] | string> => {
    const found: Agent[] = [];
    for (let page = 1; page <= 5; page++) {
      const response = await call(`/agents?per_page=100&page=${page}`);
      if (!response.ok) return failure(response, "listing agents");
      const agents = (await response.json()) as Agent[];
      found.push(...agents.filter((agent) => agent.connection_state === "connected" && onQueue(agent, config.queues)));
      if (agents.length < 100) break;
    }
    return found;
  };

  const resume = async (agents: readonly string[]): Promise<string[]> => {
    const problems: string[] = [];
    for (const id of agents) {
      try {
        const response = await call(`/agents/${encodeURIComponent(id)}/resume`, { method: "PUT", body: "{}" });
        // 422 "Agent is not paused": its timeout already resumed it. 404: it is gone. Both are done.
        if (!response.ok && response.status !== 422 && response.status !== 404) problems.push(await failure(response, `resuming agent ${id}`));
      } catch (error) {
        problems.push(`resuming agent ${id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return problems;
  };

  return {
    async takingJobs() {
      try {
        const agents = await listAgents();
        return typeof agents === "string" || agents.some((agent) => agent.paused !== true);
      } catch {
        return true;
      }
    },

    async pause(note, minutes) {
      let agents: Agent[] | string;
      try { agents = await listAgents(); } catch (error) { return `listing agents: ${error instanceof Error ? error.message : String(error)}`; }
      if (typeof agents === "string") return agents;
      if (agents.length === 0) return `no connected agent on queue ${config.queues.join(", ")}`;
      const hold: FenceHold = { agents: agents.map((agent) => agent.id), paused: [] };
      for (const agent of agents) {
        // Paused by an operator, or by a pause whose timeout has not run out:
        // fenced already, and not ours to resume.
        if (agent.paused === true) continue;
        let why: string | null = null;
        try {
          const response = await call(`/agents/${encodeURIComponent(agent.id)}/pause`, {
            method: "PUT",
            body: JSON.stringify({ note, timeout_in_minutes: Math.max(1, Math.min(MAX_PAUSE_MINUTES, minutes)) }),
          });
          if (response.ok) hold.paused.push(agent.id);
          else {
            const said = await failure(response, `pausing ${agent.name ?? agent.id}`);
            // Already paused, by an operator or a timeout not yet run out: fenced, but not ours to resume.
            if (!(response.status === 422 && /already paused/i.test(said))) why = said;
          }
        } catch (error) {
          why = `pausing ${agent.name ?? agent.id}: ${error instanceof Error ? error.message : String(error)}`;
        }
        if (why !== null) {
          // An agent that kept taking jobs would make the drain's agent read a lie. Undo, and say why.
          await resume(hold.paused);
          return why;
        }
      }
      return hold;
    },

    async busy(ids) {
      const running: string[] = [];
      for (const id of ids) {
        let response: Response;
        try { response = await call(`/agents/${encodeURIComponent(id)}`); }
        catch (error) { return { busy: true, detail: `could not read agent ${id}: ${error instanceof Error ? error.message : String(error)}` }; }
        if (response.status === 404) continue; // gone: it runs nothing on this host
        if (!response.ok) return { busy: true, detail: await failure(response, `reading agent ${id}`) };
        const agent = (await response.json()) as Agent;
        const job = runningJob(agent);
        if (job !== null) running.push(`${agent.name ?? id} running ${job}`);
      }
      return running.length > 0
        ? { busy: true, detail: `paused agents still finishing: ${running.join(", ")}` }
        : { busy: false, detail: `the ${config.queues.join(", ")} agents are paused and idle` };
    },

    resume,
  };
}

/**
 * `--check-token`: the token carries exactly read_agents and write_agents.
 * 2 when Buildkite refuses it, 75 when Buildkite could not be asked (#653).
 */
export async function checkToken(token: string, fetcher: Fetcher = fetch): Promise<{ code: number; message: string }> {
  if (!isSendable(token)) return { code: 2, message: `RALPH_HOST_LEASE_BUILDKITE_TOKEN ${UNSENDABLE}` };
  let scopes: string[] = [];
  try {
    const response = await fetcher(`${API}/access-token`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (isOutageStatus(response.status)) {
      return { code: CHECK_UNREACHABLE_EXIT, message: `Buildkite ${response.status} reading the token` };
    }
    if (!response.ok) return { code: 2, message: `Buildkite ${response.status} reading the token (missing, wrong or revoked)` };
    scopes = ((await response.json()) as { scopes?: string[] }).scopes ?? [];
  } catch (error) {
    return { code: CHECK_UNREACHABLE_EXIT, message: `Buildkite unreachable: ${error instanceof Error ? error.message : String(error)}` };
  }
  const exact = scopes.length === FENCE_SCOPES.length && FENCE_SCOPES.every((scope) => scopes.includes(scope));
  return exact
    ? { code: 0, message: `Buildkite agent-pause token ok, ${FENCE_SCOPES.join(" + ")} only` }
    : { code: 3, message: `the Buildkite agent-pause token is not exactly ${FENCE_SCOPES.join(" + ")} (${scopes.join(", ") || "no scopes"}); refusing to use it` };
}

if (import.meta.main) {
  const token = process.env.RALPH_HOST_LEASE_BUILDKITE_TOKEN?.trim();
  if (process.argv[2] !== "--check-token") {
    console.error("usage: buildkite-fence.ts --check-token");
    process.exitCode = 64;
  } else if (!token) {
    console.error("buildkite-fence: RALPH_HOST_LEASE_BUILDKITE_TOKEN is not set");
    process.exitCode = 1;
  } else {
    const { code, message } = await checkToken(token);
    (code === 0 ? console.log : console.error)(`buildkite-fence: ${message}`);
    process.exitCode = code;
  }
}
