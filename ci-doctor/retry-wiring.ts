/**
 * The retry, wired: the project's CI facts, a Buildkite or GitHub Actions
 * retry, and the fences around it. Not in `ci-doctor/gate.ts` because the
 * pr-medic's gate makes the same retry and must be wired the same way, and one
 * role's gate must not import another's (#314).
 */
import { ticketsGh } from "./gh";
import { storePathFromGit } from "./store";
import { Buildkite, pipelineFromChecks, resolveOrg, retryTokenFrom, tokenFrom } from "../ci/bk-log";
import { requiredFromBase } from "../ci/check-reading";
import {
  CI_READ_GH_CALLS,
  leaseInUse,
  readCi,
  readStore as readHostLeaseStore,
  storePathFromGit as hostLeaseStorePath,
} from "../claims/host-lease";
import { loadProjectConfig } from "../loop/project-config";
import { isActionsProject } from "./actions-source";
import type { RetryDeps } from "./retry";
import { gitIn } from "./scan";

/**
 * What the scan and the retry both read about the project: its required
 * checks (which say whose CI it is), its repository and base branch, and its
 * config. Read leniently: a missing config leaves the env's answers, and the
 * caller decides what an empty one means. The checks are the base branch's as
 * of now, so a loop that has run for days sees a change to them (#608).
 */
export function projectCi(root: string, env: NodeJS.ProcessEnv): { required: string[]; repo: string | null; baseBranch: string; config: unknown } {
  let config: unknown = null;
  let repo: string | null = env.RALPH_PROJECT_REPO?.trim() || null;
  let baseBranch = env.RALPH_BASE_BRANCH?.trim() || "";
  // Asked with the environment as it is: with no RALPH_BASE_BRANCH the list is
  // the startup one or the project's own config, never the config's base branch.
  const required = requiredFromBase(env, root, "ci-doctor");
  try {
    const loaded = loadProjectConfig(root);
    config = loaded;
    repo ??= loaded.repo;
    if (baseBranch === "") baseBranch = loaded.baseBranch;
  } catch {
    // Read leniently, as `configuredPollSeconds` does: a project without a readable
    // config still gets the ceilings `retry.ts` clamps to.
  }
  // One fallback for the scan and the retry: an env-only project (no readable
  // config, no RALPH_BASE_BRANCH) must not get a scan on `main` and no retry.
  if (baseBranch === "") baseBranch = "main";
  return { required, repo, baseBranch, config };
}

/**
 * Everything a retry needs but the poll's allowance, or undefined when this
 * gate cannot make one (see `retryDep`). Exported for the pr-medic's gate
 * (felipearos/ralph#246), whose one retry per head commit is the same write
 * under the same fences and must not be wired a second way.
 *
 * It captures the required checks, so the doctor's gate, which polls for days,
 * asks `retryWiring` instead. The medic's gate keeps this one on purpose: its
 * retry goes to a build that `pr-medic/known-red.ts` found through the pipeline
 * read at the same moment. A retry wired later could send that build's job to
 * another CI, and spend the head's one retry on it.
 */
export function retryDepsFrom(
  root: string,
  env: NodeJS.ProcessEnv,
  project: ReturnType<typeof projectCi> = projectCi(root, env),
): Omit<RetryDeps, "afford"> | undefined {
  if (isActionsProject(project.required, env)) return actionsRetryDeps(root, project);
  const token = retryTokenFrom(env);
  const readToken = tokenFrom(env);
  // From the list already in hand, not `configuredPipeline`, which would read
  // it again: the provider, the pipeline and the idle check must agree.
  const pipeline = env.RALPH_BUILDKITE_PIPELINE?.trim() || pipelineFromChecks(project.required);
  // The READ token is required as well, and not only because the scan needs
  // it: `resolveOrg` asks `/builds` and `/organizations`, and a token whose
  // scope list is exactly `write_builds` — which is the only kind
  // `--check-retry-token` accepts — can read neither. Resolving the org with
  // the retry token therefore threw on every poll, so the feature never fired
  // unless `RALPH_BUILDKITE_ORG` happened to be set, and printed a `fault`
  // line each time. Both review axes found it independently.
  if (token === null || readToken === null || pipeline === null) return undefined;
  const { config, repo, baseBranch, required } = project;
  if (repo === null || baseBranch === "") return undefined;
  const writer = new Buildkite(token);
  const reader = new Buildkite(readToken);
  const git = gitIn(root);
  // Resolved successfully at most once per process (a failure is asked again,
  // below), and only when there is a retry to make:
  // `resolveOrg` is itself one or two Buildkite reads unless
  // `RALPH_BUILDKITE_ORG` is set, so the eager version paid them on every poll
  // whatever the fences said — and on a project whose organization is
  // ambiguous it logged a `fault` every five minutes with no candidate in
  // sight. Asked with the READER: a token whose scope list is exactly
  // `write_builds` can answer neither of its probes.
  let org: Promise<string> | null = null;
  const deps: Omit<RetryDeps, "afford"> = {
    storePath: storePathFromGit(root),
    // A failure is forgotten rather than memoised, as `pr-medic/known-red.ts`
    // does: this process polls for days, and one blip must not end the retry.
    org: () =>
      (org ??= resolveOrg(reader, env, pipeline).catch((error: unknown) => {
        org = null;
        throw error;
      })),
    pipeline,
    baseBranch,
    config,
    now: () => Date.now(),
    put: (path) => writer.put(path),
    readCi: () => readCi(repo, baseBranch, required),
    hostLeaseBusy: () => leaseInUse(readHostLeaseStore(hostLeaseStorePath(root)), Date.now()),
    ciReadCalls: CI_READ_GH_CALLS,
    branchHead: (branch) => {
      const out = git(["ls-remote", "--heads", "origin", branch]);
      const sha = out === null ? null : /^([0-9a-f]{40})\s/.exec(out)?.[1];
      return sha ?? null;
    },
  };
  return deps;
}

/**
 * `retryDepsFrom` for the doctor's gate, asked once per poll. The gate's process lives for
 * days, so a list captured when it started goes stale when the base branch
 * changes its required checks, and with it the provider and the pipeline (#608).
 * The same object comes back while the list is unchanged, because it memoises
 * the Buildkite organization.
 */
export function retryWiring(root: string, env: NodeJS.ProcessEnv): () => Omit<RetryDeps, "afford"> | undefined {
  let last: { list: string; deps: Omit<RetryDeps, "afford"> | undefined } | null = null;
  return () => {
    const project = projectCi(root, env);
    const list = JSON.stringify(project.required);
    if (last === null || last.list !== list) last = { list, deps: retryDepsFrom(root, env, project) };
    return last.deps;
  };
}

/** `git ls-remote` for one branch's head, or null. */
const headOf =
  (root: string) =>
  (branch: string): string | null => {
    const out = gitIn(root)(["ls-remote", "--heads", "origin", branch]);
    const sha = out === null ? null : /^([0-9a-f]{40})\s/.exec(out)?.[1];
    return sha ?? null;
  };

/**
 * The retry for a GitHub Actions project: one job re-run through gh's own
 * auth, so no token of ours is needed. The organization and pipeline retry.ts
 * passes along are the repo itself; the job id is all the path needs.
 */
function actionsRetryDeps(root: string, project: ReturnType<typeof projectCi>): Omit<RetryDeps, "afford"> | undefined {
  const { config, repo, baseBranch, required } = project;
  if (repo === null || baseBranch === "") return undefined;
  return {
    storePath: storePathFromGit(root),
    org: async () => repo,
    pipeline: repo,
    retryPath: (_org, _pipeline, _build, job) => `repos/${repo}/actions/jobs/${job}/rerun`,
    // The re-run is itself a `gh api` POST, charged to the gate's allowance.
    putGhCalls: 1,
    baseBranch,
    config,
    now: () => Date.now(),
    // A failed POST rejects with gh's own words, so retry.ts reports a `fault`.
    put: async (path) => {
      const ran = await ticketsGh(["api", "-X", "POST", path]);
      if (ran.outcome !== "ok") throw new Error((ran.reason || ran.stdout || "gh api failed").trim());
    },
    readCi: () => readCi(repo, baseBranch, required),
    hostLeaseBusy: () => leaseInUse(readHostLeaseStore(hostLeaseStorePath(root)), Date.now()),
    ciReadCalls: CI_READ_GH_CALLS,
    branchHead: headOf(root),
  };
}
