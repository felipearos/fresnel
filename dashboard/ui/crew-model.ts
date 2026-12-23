/**
 * An agent's supervisors in a project of several repositories (#927), as its
 * card and its page list them: one is at work, the others wait their turn, and
 * one that is down or has no checkout says so.
 */
import type { DashboardLoop, LoopSupervisorView } from "../contracts";
import type { Tone } from "./agents-model";

export interface SupervisorLine {
  repo: string;
  state: string;
  tone: Tone;
  worktree: string | null;
}

type CrewEntry = Pick<DashboardLoop, "repo" | "supervisors" | "stage" | "claims">;

/** Whether the supervisor the row reads has something in hand, rather than waiting for something to take. */
const atWork = (entry: CrewEntry): boolean =>
  entry.claims.some((claim) => claim.status === "active") || (entry.stage !== null && entry.stage !== "gate" && entry.stage !== "stopped");

function lineOf(entry: CrewEntry, supervisor: LoopSupervisorView): Omit<SupervisorLine, "repo" | "worktree"> {
  switch (supervisor.supervisor) {
    case "none":
      return { state: "no checkout", tone: "warn" };
    case "unknown":
      return { state: "cannot be seen", tone: "warn" };
    case "dead":
      return supervisor.loopStatus === "failed" || supervisor.loopStatus === "blocked" ? { state: supervisor.loopStatus, tone: "bad" } : { state: "not running", tone: "neutral" };
    case "alive": {
      const working = atWork(entry) && entry.supervisors?.find((each) => each.repo === entry.repo)?.supervisor === "alive";
      if (!working) return { state: "waiting for a ticket", tone: "neutral" };
      return supervisor.repo === entry.repo ? { state: "working here", tone: "good" } : { state: "waiting its turn", tone: "neutral" };
    }
  }
}

/** One line per repository the agent runs in, home first; none in a project of one repository. */
export const supervisorLines = (entry: CrewEntry): SupervisorLine[] =>
  (entry.supervisors ?? []).map((supervisor) => ({ repo: supervisor.repo, worktree: supervisor.worktree, ...lineOf(entry, supervisor) }));

/** The repositories it has no checkout in. */
export const missingCheckouts = (entry: Pick<DashboardLoop, "supervisors">): string[] => (entry.supervisors ?? []).flatMap(({ repo, supervisor }) => (supervisor === "none" ? [repo] : []));

/** The repositories where it is down while it runs in another: what the header's one Start cannot say. */
export function downBeside(entry: Pick<DashboardLoop, "supervisors">): string[] {
  const all = entry.supervisors ?? [];
  return all.some(({ supervisor }) => supervisor === "alive") ? all.flatMap(({ repo, supervisor }) => (supervisor === "dead" ? [repo] : [])) : [];
}

/** Whether any of its supervisors runs, or cannot be told not to: what a delete and a setup wait for. */
export const anyLive = (entry: Pick<DashboardLoop, "supervisor" | "supervisors">): boolean =>
  entry.supervisors === undefined ? entry.supervisor !== "dead" : entry.supervisors.some(({ supervisor }) => supervisor === "alive" || supervisor === "unknown");

/** "api", "api and web", "api, web and docs". */
export const namesOf = (names: readonly string[]): string => (names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)!}`);
