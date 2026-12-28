import { describe, expect, it } from "vitest";

import type { TaskCostView } from "../contracts";
import { firstUsageAsk, pageTasks, taskKey, type UsageAsk } from "../usage-tasks";
import { paginate } from "./pager-model";
import { askFor, findTask, FIRST_TASKS, isFirstAsk, isPaged, sliceOf, tablePage, TASKS_PER_PAGE, type TaskListState, type UsageTasks, wholeSlice } from "./task-list-model";

const TASKS = Array.from({ length: 130 }, (_, n) => ({ loop: n % 2 === 0 ? "ada" : "bo", issue: n, unpricedTokens: 0, stages: [], models: [] }) as unknown as TaskCostView);
/** What a server that pages answers. */
const answer = (ask: UsageAsk): UsageTasks => pageTasks(ask.only === null ? TASKS : TASKS.filter((task) => task.loop === ask.only), ask);
const at = (over: Partial<TaskListState>): TaskListState => ({ ...FIRST_TASKS, ...over });
const FIRST = answer(firstUsageAsk(null));
const far = taskKey(TASKS[120]!);

describe("the task table over a server that pages", () => {
  it("draws on every page the rows the whole list would", () => {
    for (let page = 0; page <= 14; page += 1) {
      const slice = sliceOf(answer(askFor(null, at({ at: page }), [])))!;
      expect(tablePage(slice, page)).toEqual(paginate(TASKS, page, TASKS_PER_PAGE));
    }
  });

  it("stays inside the first read for its five pages, and asks for one block past them", () => {
    for (const page of [0, 1, 4]) expect(isFirstAsk(askFor(null, at({ at: page }), []))).toBe(true);
    expect(askFor(null, at({ at: 5 }), [])).toMatchObject({ rowsOnly: true, offset: 50, limit: 50 });
    expect(askFor(null, at({ at: 9 }), []).offset).toBe(50);
    expect(isFirstAsk(askFor(null, at({ query: " " }), []))).toBe(true);
    expect(isFirstAsk(askFor(null, at({ query: "x" }), []))).toBe(false);
    expect(isFirstAsk(askFor(null, FIRST_TASKS, [far]))).toBe(false);
    expect(isFirstAsk(askFor("ada", FIRST_TASKS, []))).toBe(true);
  });

  it("reads a phone's list from its first row to the last one shown", () => {
    expect(askFor(null, at({ rows: 5 }), [])).toMatchObject({ offset: 0, limit: 50 });
    expect(askFor(null, at({ rows: 55 }), [])).toMatchObject({ offset: 0, limit: 100 });
  });

  it("looks for an open task in every row it has, and knows gone from not read yet", () => {
    expect(findTask(taskKey(TASKS[3]!), FIRST, null, [])).toBe(TASKS[3]);
    expect(findTask(far, FIRST, null, [])).toBeUndefined();
    expect(findTask(far, FIRST, answer(askFor(null, FIRST_TASKS, [far])), [far])).toBe(TASKS[120]);
    expect(findTask("ada:999", FIRST, answer(askFor(null, FIRST_TASKS, ["ada:999"])), ["ada:999"])).toBeNull();
  });
});

describe("the task table over an answer that holds every task", () => {
  const OLDER: UsageTasks = { tasks: TASKS };

  it("needs no second read, from a short list or a server that does not page", () => {
    expect(isPaged(FIRST)).toBe(true);
    expect(isPaged(OLDER)).toBe(false);
    expect(isPaged(pageTasks(TASKS.slice(0, 50), firstUsageAsk(null)))).toBe(false);
    expect(findTask("ada:999", OLDER, null, [])).toBeNull();
  });

  it("cuts an older server's report to the loop, the search and the counts itself", () => {
    const slice = wholeSlice(OLDER, "ada", at({ query: "12" }));
    expect(slice.page).toMatchObject({ offset: 0, all: 65, loops: ["ada"] });
    expect(slice.tasks.every((task) => task.loop === "ada" && String(task.issue).includes("12"))).toBe(true);
    expect(slice.page.total).toBe(slice.tasks.length);
    expect(wholeSlice({ tasks: [] }, null, FIRST_TASKS).page.all).toBe(0);
  });
});
