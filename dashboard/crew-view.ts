/**
 * An agent of a project with several repositories (#927): a supervisor in each,
 * and one row for all of them. Pure, and read by the page's projection, the
 * health read and the routes, so all three mean the same supervisor.
 */
import type { LoopRole, LoopStateView, RepoAnswer, RuntimeLoop } from "./contracts";

/**
 * The roles that run in the home repository alone, as `homeOnly` in
 * `roles/roles.ts` says it; `contract-parity.test.ts` holds the two together.
 */
export const HOME_ONLY_ROLES: readonly LoopRole[] = ["triager", "clerk", "sentinel"];

/** The repositories a role has a supervisor in, of a project's. */
export const reposFor = <Repo extends { home: boolean }>(repos: readonly Repo[], role: LoopRole): Repo[] =>
  repos.filter((repo) => repo.home || !HOME_ONLY_ROLES.includes(role));

type SupervisorRead = Pick<RuntimeLoop, "loopStatus" | "supervisor"> & { state: Pick<LoopStateView, "stage"> | null };

/**
 * Which of an agent's supervisors its one row reads: the one with a ticket in
 * hand, running or not, else the one past its gate, else one that stopped and wants a look,
 * else any that is running, else the first, which is home's.
 */
export function supervisorShown<Entry extends SupervisorRead>(entries: readonly Entry[], holdsClaim: (entry: Entry) => boolean = () => false): Entry | null {
  const rank = (entry: Entry): number => {
    if (entry.state === null) return 5;
    const alive = entry.supervisor === "alive";
    if (holdsClaim(entry)) return 0;
    if (alive && entry.state.stage !== "gate" && entry.state.stage !== "stopped") return 1;
    if (entry.loopStatus === "failed" || entry.loopStatus === "blocked") return 2;
    return alive ? 3 : 4;
  };
  return entries.reduce<Entry | null>((best, entry) => (best === null || rank(entry) < rank(best) ? entry : best), null);
}

/** One repository's answer to a command sent to all of an agent's supervisors. */
export interface Answered<Result> {
  repo: string;
  result: Result;
  ok: boolean;
}

/**
 * The answers as one. The result is the first refusal's, else the first's, so a
 * page that knows nothing of repositories still says the worst; `why` names each
 * repository that did not do it, or says how many did.
 */
export function joinAnswers<Result extends { outcome: string; why: string }>(answers: readonly Answered<Result>[]): Result & { repos: RepoAnswer[] } {
  const refused = answers.filter((answer) => !answer.ok);
  const lead = (refused[0] ?? answers[0]!).result;
  const done = answers.filter((answer) => answer.ok).map((answer) => answer.repo);
  const why =
    refused.length === 0
      ? answers.map(({ repo, result }) => `${repo}: ${result.why}`).join("; ")
      : `${refused.map(({ repo, result }) => `${repo}: ${result.why}`).join("; ")}${done.length === 0 ? "" : `. Done in ${done.join(", ")}`}`;
  return { ...lead, why, repos: answers.map(({ repo, result, ok }) => ({ repo, ok, outcome: result.outcome, why: result.why })) };
}
