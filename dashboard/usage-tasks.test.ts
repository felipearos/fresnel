import { describe, expect, it } from "vitest";

import type { LoopSpendView, ProjectUsageReport, TaskCostView } from "./contracts";
import { summarizeUsage } from "./usage";
import { firstUsageAsk, matchingTasks, pageTasks, parseUsageAsk, TASK_BLOCK, taskKey, usageAnswer, usageQueryString, type UsageAsk } from "./usage-tasks";

const LOOPS = ["ada", "bo", "cy"];
const STAGES = ["orchestrator", "coder", "review"];
const task = (n: number): TaskCostView => ({
  loop: LOOPS[n % 3]!,
  issue: n % 40 === 7 ? null : 1000 - n,
  costUsd: n / 10,
  runs: 1,
  iterations: 1,
  unpricedTokens: n === 120 ? 5 : 0,
  unreported: false,
  firstAt: "2026-12-01T00:00:00.000Z",
  lastAt: "2026-12-02T00:00:00.000Z",
  stages: [{ stage: STAGES[n % 3 === 0 && n > 90 ? 2 : n % 2]!, costUsd: 1 }],
  models: [{ model: n % 5 === 0 ? "sonnet" : "opus", costUsd: 1, tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }],
});
const loop = (name: string): LoopSpendView => ({ loop: name, costUsd: 9, last7d: 1, runs: 3, unpricedTokens: 0, models: [] });
const TASKS = Array.from({ length: 130 }, (_, n) => task(n));
const REPORT: ProjectUsageReport = {
  ...summarizeUsage([], 0),
  spend: { total: 27, last5h: 1, last24h: 2, last7d: 3 },
  models: [{ model: "opus", costUsd: 27, tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }],
  loops: LOOPS.map(loop),
  tasks: TASKS,
  account: { projects: [] } as never,
  usagebar: { state: "reading" } as never,
  machineSpend: { state: "reading" } as never,
};
const ask = (over: Partial<UsageAsk> = {}): UsageAsk => ({ ...firstUsageAsk(null), ...over });
const keys = (tasks: readonly TaskCostView[]): string[] => tasks.map(taskKey);

describe("the usage query", () => {
  it.each([
    firstUsageAsk(null),
    firstUsageAsk("ada"),
    ask({ rowsOnly: true, loop: "bo", query: "a&b=c #12", offset: 100, limit: 100, also: ["ada:12", "bo:none"] }),
  ])("comes back from its own URL: %j", (asked) => {
    expect(parseUsageAsk(new URLSearchParams(usageQueryString(asked)))).toEqual(asked);
  });

  it("is one URL for one question", () => {
    expect(usageQueryString(ask({ also: ["b:2", "a:1", "b:2"], query: " x " }))).toBe(usageQueryString(ask({ also: ["a:1", "b:2"], query: "x" })));
  });

  it("asks for nothing without a page, so an older page and the bridge keep the whole report", () => {
    expect(parseUsageAsk(new URLSearchParams(""))).toBeNull();
    expect(parseUsageAsk(new URLSearchParams("range=week&only=ada"))).toBeNull();
    expect(usageAnswer(REPORT, null)).toBe(REPORT);
  });

  it.each([
    ["offset=-4&limit=0", 0, 1],
    ["offset=x&limit=y", 0, TASK_BLOCK],
    ["offset=1.5&limit=1e99", 0, TASK_BLOCK],
    ["limit=&offset=", 0, TASK_BLOCK],
    ["limit=20", 0, 20],
  ])("clamps %s rather than fail", (search, offset, limit) => {
    expect(parseUsageAsk(new URLSearchParams(search))).toMatchObject({ offset, limit });
  });
});

describe("a page of tasks", () => {
  it.each([
    ["", null],
    ["", "ada"],
    ["sonnet", null],
    ["no issue", null],
    ["review", "ada"],
    ["nothing like it", null],
  ])("puts together, block by block, exactly what the whole list's filter gives: %j in %j", (query, inLoop) => {
    const whole = matchingTasks(TASKS, query, inLoop);
    const seen: TaskCostView[] = [];
    let offset = 0;
    do {
      const { tasks, taskPage } = pageTasks(TASKS, ask({ query, loop: inLoop, offset, limit: 7 }));
      expect(taskPage).toMatchObject({ offset, total: whole.length, all: TASKS.length, loops: LOOPS, unpriced: true });
      seen.push(...tasks);
      offset += 7;
    } while (offset < whole.length);
    expect(seen).toEqual(whole);
  });

  it("names the stages in the order the whole list does, not the page", () => {
    expect(pageTasks(TASKS, ask({ limit: 2 })).taskPage.stages).toEqual(["orchestrator", "coder", "review"]);
  });

  it("gives the last page for one past the end, after a list that shrank", () => {
    const { tasks, taskPage } = pageTasks(TASKS, ask({ offset: 500 }));
    expect(taskPage.offset).toBe(100);
    expect(keys(tasks)).toEqual(keys(TASKS.slice(100)));
    expect(pageTasks([], ask({ offset: 500 }))).toMatchObject({ tasks: [], taskPage: { offset: 0, total: 0, all: 0 } });
  });

  it("sends a named task from wherever it sits, whatever the filter, and never twice", () => {
    const far = taskKey(TASKS[121]!);
    const near = taskKey(TASKS[0]!);
    const { taskPage } = pageTasks(TASKS, ask({ query: "sonnet", also: [far, near, "gone:1"] }));
    expect(keys(taskPage.also)).toEqual([far]);
  });
});

describe("the report cut to a question", () => {
  it("keeps every total of the project beside the first tasks", () => {
    const { tasks, taskPage, ...rest } = usageAnswer(REPORT, firstUsageAsk(null));
    const { tasks: _tasks, ...whole } = REPORT;
    expect(rest).toEqual(whole);
    expect(tasks).toEqual(TASKS.slice(0, TASK_BLOCK));
    expect(taskPage!.all).toBe(130);
  });

  it("is one loop's own spend and tasks for its page, without the plan, the account or the machine", () => {
    const own = usageAnswer(REPORT, firstUsageAsk("bo"));
    expect(own.loops).toEqual([loop("bo")]);
    expect(own.tasks).toEqual(TASKS.filter((entry) => entry.loop === "bo"));
    expect(own.taskPage).toMatchObject({ total: 43, all: 43, loops: ["bo"], unpriced: false });
    for (const field of ["account", "usagebar", "machineSpend"]) expect(own).not.toHaveProperty(field);
    expect(usageAnswer(REPORT, firstUsageAsk("nobody"))).toMatchObject({ loops: [], tasks: [], taskPage: { all: 0 } });
  });

  it("is only the rows for a later page", () => {
    const rows = usageAnswer(REPORT, ask({ rowsOnly: true, offset: 50 }));
    expect(rows).toMatchObject({ loops: [], models: [], daily: [], taskPage: { offset: 50, all: 130 } });
    expect(rows.tasks).toEqual(TASKS.slice(50, 100));
  });
});
