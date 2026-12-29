/**
 * The Usage page's and a loop's task table, over a server that sends the
 * tasks a page at a time: which page to ask for, and what to draw of the
 * answer. Every count is over all the tasks, never the page. Pure.
 */
import type { TaskCostView, TaskPageView } from "../contracts";
import { firstUsageAsk, pageTasks, TASK_BLOCK, taskKey, usageQueryString, type UsageAsk } from "../usage-tasks";
import { paginateSlice, type Page } from "./pager-model";

/** What the reader chose: the filter, the desktop's page, and the rows a phone's "Show more" has reached. */
export interface TaskListState {
  query: string;
  loop: string | null;
  at: number;
  rows: number;
}

export const FIRST_TASKS: TaskListState = { query: "", loop: null, at: 0, rows: 0 };

/** Rows a page of the desktop's table draws. */
export const TASKS_PER_PAGE = 10;

/** Some of the tasks that pass the filter, and what is said of all of them. */
export interface TaskSlice {
  tasks: readonly TaskCostView[];
  page: TaskPageView;
}

/** What one answer holds of the list. */
export interface UsageTasks {
  tasks: readonly TaskCostView[];
  taskPage?: TaskPageView;
}

/**
 * Whether the rest of the list is the server's to send. Not when the first
 * answer already holds every task (a short list, or a server that does not
 * page): the page then filters and pages it itself, without a read.
 */
export const isPaged = (first: UsageTasks): boolean => first.taskPage !== undefined && first.taskPage.all > first.tasks.length;

/** The read that draws `state`, in whole blocks so that most of the reader's steps stay inside one already read. */
export function askFor(only: string | null, state: TaskListState, also: readonly string[]): UsageAsk {
  const from = Math.max(0, state.at) * TASKS_PER_PAGE;
  const to = Math.max(from + TASKS_PER_PAGE, state.rows);
  const offset = Math.floor(from / TASK_BLOCK) * TASK_BLOCK;
  return {
    only,
    rowsOnly: true,
    loop: state.loop,
    query: state.query.trim(),
    offset,
    limit: Math.ceil((to - offset) / TASK_BLOCK) * TASK_BLOCK,
    also,
  };
}

/** Whether the read the page opened with already draws `ask`. */
export const isFirstAsk = (ask: UsageAsk): boolean => usageQueryString({ ...ask, rowsOnly: false }) === usageQueryString(firstUsageAsk(ask.only));

/** The whole list's own slice for `state`: every task that passes, from the first. */
export function wholeSlice(first: UsageTasks, only: string | null, state: TaskListState): TaskSlice {
  // A server that does not page sends every loop's tasks, whatever was asked.
  const own = only === null ? first.tasks : first.tasks.filter((task) => task.loop === only);
  const { tasks, taskPage } = pageTasks(own, { query: state.query, loop: state.loop, offset: 0, limit: Math.max(1, own.length), also: [] });
  return { tasks, page: taskPage };
}

export const sliceOf = (answer: UsageTasks): TaskSlice | null => (answer.taskPage === undefined ? null : { tasks: answer.tasks, page: answer.taskPage });

/** The desktop's page `at` out of a slice. A page past the end clamps to the last, as `paginate` does. */
export const tablePage = ({ tasks, page }: TaskSlice, at: number): Page<TaskCostView> => paginateSlice(tasks, page.offset, page.total, at, TASKS_PER_PAGE);

/** A task by key among what was read; undefined while the server has not been asked for it, null once it is known to be gone. */
export function findTask(key: string, first: UsageTasks, answer: UsageTasks | null, askedAlso: readonly string[]): TaskCostView | null | undefined {
  const known = [first.tasks, first.taskPage?.also, answer?.tasks, answer?.taskPage?.also];
  for (const tasks of known) {
    const found = tasks?.find((task) => taskKey(task) === key);
    if (found !== undefined) return found;
  }
  if (!isPaged(first)) return null;
  return answer !== null && askedAlso.includes(key) ? null : undefined;
}
