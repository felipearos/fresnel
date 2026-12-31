/**
 * `ticket-work`: Orca's workspaces with an agent in them, and the tickets they
 * are about. Run by `plugins/ticket-work.ts` for the dashboard, never by a loop.
 */
import { namedIssues, originOf, type PluginWork } from "../ticket-work";
import { invokeOrca, type Called } from "./cli";

export const TICKET_WORK_VERBS = ["worktree ps"] as const;
export type TicketWorkCall = (verb: (typeof TICKET_WORK_VERBS)[number], args: string[]) => Called;

/** Under the 5s its caller waits. `ps` is answered by a running Orca; with none it is refused. */
export const callOrcaForWork: TicketWorkCall = (verb, args) => invokeOrca(verb, args, TICKET_WORK_VERBS, "orca-ticket-work", ["--inject"], 4_000);

type Row = Record<string, unknown>;
const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.filter((row): row is Row => typeof row === "object" && row !== null) : []);
const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const count = (value: unknown): number => (typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0);

export function workOfWorkspace(row: Row, origin: (folder: string) => string | null = originOf): PluginWork | null {
  const agents = rows(row.agents);
  // A checkout nobody has an agent or a terminal in is not work.
  if (row.isArchived === true || (agents.length === 0 && count(row.liveTerminalCount) === 0)) return null;
  const path = text(row.path);
  const repo = path === null ? null : origin(path);
  const name = text(row.displayName) ?? "Workspace";
  const linked = rows(row.linkedItems).map((item) => text(item.url)).filter((url) => url !== null);
  const pulls = linked.filter((url) => /\/pull\/\d+/.test(url));
  // Whatever tracker it is on: GitHub's `/issues/12`, Linear's `/issue/AND-12`, Jira's `/browse/OA-12`.
  const issues = linked.filter((url) => /\/(?:issues?|browse)\/[\w-]*\d/.test(url));
  if (repo !== null && count(row.linkedIssue) > 0) issues.push(`${repo}/issues/${count(row.linkedIssue)}`);
  if (repo !== null && count(row.linkedPR) > 0) pulls.push(`${repo}/pull/${count(row.linkedPR)}`);
  const at = count(row.lastActivityAt);
  return {
    name,
    state: agents.some((agent) => agent.state === "working") ? "working" : "waiting",
    at: at === 0 ? null : new Date(at).toISOString(),
    issues: issues.length + pulls.length > 0 ? [...new Set(issues)] : namedIssues(repo, name, text(row.branch)?.replace(/^refs\/heads\//, "") ?? null),
    pulls: [...new Set(pulls)],
  };
}

export function ticketWorkInOrca(call: TicketWorkCall = callOrcaForWork): { ok: boolean; why?: string; work?: PluginWork[] } {
  const listed = call("worktree ps", []);
  if (!listed.ok) return { ok: false, why: listed.why };
  return { ok: true, work: rows(listed.result?.worktrees).map((row) => workOfWorkspace(row)).filter((work) => work !== null) };
}
