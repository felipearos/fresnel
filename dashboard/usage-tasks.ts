/**
 * Cutting the usage report down to what a page draws, shared by everything
 * that answers `GET /api/usage` (the local server, the hosted function, the
 * preview, the demo) and by the page, which cuts a whole report itself when
 * the server it reads does not (an older host). Pure, and imports only the
 * contracts and the text match, so both sides can load it.
 */
import { matchesQuery } from "./alert-filter";
import type { ProjectUsageReport, TaskCostView, TaskPageView } from "./contracts";

/** What one read of the usage route asks for. */
export interface UsageAsk {
  /** One loop's usage alone; null is the whole project's. */
  only: string | null;
  /** The task rows and their counts, without the rest of the report: a later page of a table already on screen. */
  rowsOnly: boolean;
  /** The table's filter: a loop, and the search text. */
  loop: string | null;
  query: string;
  offset: number;
  limit: number;
  /** Keys (`taskKey`) of tasks to send wherever they sit in the list: an open sheet's, a loop's current ticket. */
  also: readonly string[];
}

/** Tasks one answer carries: several of the page's own pages, so turning one rarely waits. */
export const TASK_BLOCK = 50;

/** The read a page opens with: the newest tasks, unfiltered. */
export const firstUsageAsk = (only: string | null): UsageAsk => ({ only, rowsOnly: false, loop: null, query: "", offset: 0, limit: TASK_BLOCK, also: [] });

/** One issue in one loop, the same after a refresh that moves the task in the list. */
export const taskKey = (task: Pick<TaskCostView, "loop" | "issue">): string => `${task.loop}:${task.issue ?? "none"}`;

/** Keys in a fixed order, so equal asks share one URL. */
export function usageQueryString({ only, rowsOnly, loop, query, offset, limit, also }: UsageAsk): string {
  const params = new URLSearchParams();
  params.set("offset", String(offset));
  params.set("limit", String(limit));
  if (only !== null) params.set("only", only);
  if (rowsOnly) params.set("rows", "1");
  if (loop !== null) params.set("loop", loop);
  if (query.trim() !== "") params.set("q", query.trim());
  for (const key of [...new Set(also)].sort()) params.append("also", key);
  return params.toString();
}

const whole = (raw: string | null, fallback: number, min: number): number => {
  const value = raw === null || raw.trim() === "" ? Number.NaN : Number(raw);
  return Number.isSafeInteger(value) ? Math.max(min, value) : fallback;
};

/**
 * What a request asks for, or null when it asks for nothing (no `offset` and
 * no `limit`): the bare route keeps its old answer, the whole report, which
 * the bridge and an older page read. `limit` has no ceiling, since that whole
 * report is one bare read away. Numbers out of range clamp rather than fail.
 */
export function parseUsageAsk(params: URLSearchParams): UsageAsk | null {
  if (!params.has("offset") && !params.has("limit")) return null;
  const text = (key: string): string | null => {
    const value = params.get(key)?.trim() ?? "";
    return value === "" ? null : value;
  };
  return {
    only: text("only"),
    rowsOnly: params.get("rows") === "1",
    loop: text("loop"),
    query: text("q") ?? "",
    offset: whole(params.get("offset"), 0, 0),
    limit: whole(params.get("limit"), TASK_BLOCK, 1),
    also: params.getAll("also"),
  };
}

/** Whether the answer leaves out the plan, the account and the machine, so nobody need read them. */
export const isPartAsk = (ask: UsageAsk): boolean => ask.only !== null || ask.rowsOnly;

/** The tasks a search text and a loop leave; a null loop is every loop. */
export function matchingTasks(tasks: readonly TaskCostView[], query: string, loop: string | null): TaskCostView[] {
  return tasks.filter(
    (task) =>
      (loop === null || task.loop === loop) &&
      matchesQuery(
        query,
        task.issue,
        task.issue === null ? "no issue" : null,
        task.loop,
        ...task.stages.map((stage) => stage.stage),
        ...task.models.map((model) => model.model),
      ),
  );
}

/** One page of `tasks`, with what the table says of all of them. An offset past the end gives the last page there is. */
export function pageTasks(
  tasks: readonly TaskCostView[],
  ask: Pick<UsageAsk, "query" | "loop" | "offset" | "limit" | "also">,
): { tasks: TaskCostView[]; taskPage: TaskPageView } {
  const matching = matchingTasks(tasks, ask.query, ask.loop);
  const last = Math.max(0, Math.ceil(matching.length / ask.limit) - 1) * ask.limit;
  const offset = Math.min(ask.offset, last);
  const rows = matching.slice(offset, offset + ask.limit);
  const wanted = new Set(ask.also);
  return {
    tasks: rows,
    taskPage: {
      offset,
      total: matching.length,
      all: tasks.length,
      loops: [...new Set(tasks.map((task) => task.loop))].sort(),
      stages: [...new Set(tasks.flatMap((task) => task.stages.map((stage) => stage.stage)))],
      unpriced: tasks.some((task) => task.unpricedTokens > 0),
      also: wanted.size === 0 ? [] : tasks.filter((task) => wanted.has(taskKey(task)) && !rows.includes(task)),
    },
  };
}

/** The report cut to `ask`; the report itself for a request that asks for nothing. */
export function usageAnswer(report: ProjectUsageReport, ask: UsageAsk | null): ProjectUsageReport {
  if (ask === null) return report;
  const { only } = ask;
  const page = pageTasks(only === null ? report.tasks : report.tasks.filter((task) => task.loop === only), ask);
  if (!isPartAsk(ask)) return { ...report, ...page };
  const { account: _account, usagebar: _usagebar, machineSpend: _machine, ...own } = report;
  return {
    ...own,
    ...page,
    loops: ask.rowsOnly ? [] : report.loops.filter((loop) => loop.loop === only),
    models: [],
    daily: [],
  };
}
