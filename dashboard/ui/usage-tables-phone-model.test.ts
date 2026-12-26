import { describe, expect, it } from "vitest";

import type { DailySpendView, LoopSpendView, ModelSpendView, TaskCostView } from "../contracts";
import { spendOverview } from "./spend-model";
import {
  codexTotal,
  dayRow,
  daySheet,
  loopRow,
  loopSheet,
  loopsByCost,
  matchingTasks,
  modelRow,
  NO_ISSUE_MEANS,
  PENDING_MEANS,
  phoneCaption,
  phonePage,
  projectRow,
  projectsByCost,
  projectSheet,
  recordOf,
  taskCountText,
  taskKey,
  taskRow,
  taskSheet,
  type ProjectSpend,
} from "./usage-tables-phone-model";

const NOW = Date.parse("2026-12-02T12:00:00.000Z");
const LAST_AT = "2026-12-02T11:46:00.000Z";
const TODAY = "2026-12-02";

const model = (name: string, costUsd: number | null, input = 0): ModelSpendView => ({
  model: name,
  costUsd,
  tokens: { input, output: 0, cacheRead: 0, cacheWrite: 0 },
});
const task = (over: Partial<TaskCostView> = {}): TaskCostView => ({
  loop: "ada",
  issue: 12,
  costUsd: 3.5,
  runs: 4,
  iterations: 5,
  unpricedTokens: 0,
  unreported: false,
  firstAt: LAST_AT,
  lastAt: LAST_AT,
  stages: [],
  models: [],
  ...over,
});
const loop = (over: Partial<LoopSpendView> = {}): LoopSpendView => ({
  loop: "ada",
  costUsd: 134.89,
  last7d: 17.94,
  runs: 41,
  unpricedTokens: 0,
  models: [],
  ...over,
});
const project = (name: string, last7d: number, total: number): ProjectSpend => ({
  project: name,
  spend: { last5h: 11.12, last24h: 58.83, last7d, total },
});

describe("tasks", () => {
  it("puts the iterations and the last activity under the cost", () => {
    expect(taskRow(task(), NOW)).toEqual({ key: "ada:12", value: "$3.50", facts: ["5 iterations", "14m ago"] });
  });

  it("counts one and none, and marks a pending cost", () => {
    expect(taskRow(task({ iterations: 1, unreported: true }), NOW).facts).toEqual(["1 iteration", "14m ago", "pending"]);
    expect(taskRow(task({ iterations: 0 }), NOW).facts[0]).toBe("0 iterations");
  });

  it("lists the stages costliest first and leaves the report as it was", () => {
    const stages = [
      { stage: "triage", costUsd: 1 },
      { stage: "review", costUsd: 2 },
      { stage: "idle", costUsd: 0 },
      { stage: "ship", costUsd: 1 },
    ];
    const given = structuredClone(stages);
    expect(taskSheet(task({ stages }), NOW).stages).toEqual([
      { label: "review", value: "$2.00" },
      { label: "triage", value: "$1.00" },
      { label: "ship", value: "$1.00" },
      { label: "idle", value: "$0.000" },
    ]);
    expect(stages).toEqual(given);
  });

  it("gives the unpriced total of a model that reported a cost for only some runs", () => {
    const sheet = taskSheet(task({ unpricedTokens: 2_000_000, models: [model("opencode-go/glm", 1, 3_000_000)] }), NOW);
    expect(sheet.unpricedTotal).toEqual({ label: "Unpriced tokens", value: "2M" });
    expect(sheet.unpriced).toEqual([]);
    expect(taskSheet(task({}), NOW).unpricedTotal).toBeNull();
  });

  it("gives exact tokens for the models that reported no cost", () => {
    const models = [model("claude-opus-5", 3.5, 900), model("gpt-5", null, 1_234_567), model("gpt-idle", null)];
    expect(taskSheet(task({ models }), NOW).unpriced).toEqual([
      { label: "gpt-5", value: `${new Intl.NumberFormat().format(1_234_567)} tokens` },
    ]);
  });

  it("gives the iterations, and the instant of the last activity", () => {
    const sheet = taskSheet(task(), NOW);
    expect(sheet.iterations).toEqual({ label: "Iterations", value: "5" });
    expect(sheet.lastActivity).toEqual({ label: "Last activity", value: "14m ago", at: LAST_AT });
    expect(sheet.meanings).toEqual([]);
  });

  it("says what pending and no issue mean", () => {
    expect(taskSheet(task({ issue: null, unreported: true }), NOW).meanings).toEqual([
      "An iteration of this task has not reported its cost yet: it is still running, or ended without a final report.",
      "No ledger label names the issue these runs worked on.",
    ]);
    // The desktop's tips, as they always read.
    expect(PENDING_MEANS.endsWith("report.")).toBe(true);
    expect(NO_ISSUE_MEANS).toBe("No ledger label names the issue these runs worked on");
  });

  it("finds a task again after a refresh moved it", () => {
    const open = taskKey(task({ issue: null }));
    expect(open).toBe("ada:none");
    const refreshed = [task({ issue: 99 }), task({ loop: "bo", issue: null }), task({ issue: null, costUsd: 9 })];
    expect(recordOf(refreshed, taskKey, open)?.costUsd).toBe(9);
    expect(recordOf(refreshed, taskKey, "ada:12")).toBeNull();
    expect(recordOf(refreshed, taskKey, null)).toBeNull();
  });

  const tasks = [
    task({ stages: [{ stage: "review", costUsd: 1 }] }),
    task({ loop: "bo", issue: 34, models: [model("gpt-5", null, 1)] }),
    task({ loop: "bo", issue: null }),
  ];
  it.each([
    ["", null, ["ada:12", "bo:34", "bo:none"]],
    ["34", null, ["bo:34"]],
    ["no issue", null, ["bo:none"]],
    ["review", null, ["ada:12"]],
    ["gpt", null, ["bo:34"]],
    ["ada", null, ["ada:12"]],
    ["", "bo", ["bo:34", "bo:none"]],
    ["review", "bo", []],
  ])("searches %j in loop %j", (query, inLoop, keys) => {
    expect(matchingTasks(tasks, query, inLoop).map(taskKey)).toEqual(keys);
  });

  it("counts what matches", () => {
    expect(taskCountText(3, 12)).toBe("3 of 12 tasks");
  });
});

describe("loops", () => {
  it("puts the week, the runs and the cost of a run under the cost", () => {
    expect(loopRow(loop())).toEqual({ key: "ada", value: "$134.89", facts: ["$17.94 in 7 days", "41 runs", "$3.29 a run"] });
    expect(loopRow(loop({ runs: 1 })).facts[1]).toBe("1 run");
  });

  it("has no cost of a run with no runs", () => {
    const idle = loop({ costUsd: 0, last7d: 0, runs: 0 });
    expect(loopRow(idle).facts).toEqual(["$0.000 in 7 days", "0 runs"]);
    expect(loopSheet(idle)).toEqual([
      { label: "All logs", value: "$0.000" },
      { label: "Last 7 days", value: "$0.000" },
      { label: "Runs", value: "0" },
      { label: "Per run", value: "—" },
      { label: "Codex tokens", value: "0" },
      { label: "Unpriced tokens", value: "0" },
    ]);
  });

  it("counts only Codex models as Codex tokens", () => {
    const mixed = loop({ unpricedTokens: 5_000_000, models: [model("claude-opus-5", 1, 7), model("gpt-5", null, 2_000_000), model("o3", null, 1_000_000)] });
    expect(codexTotal(mixed)).toBe(3_000_000);
    expect(loopSheet(mixed).slice(3)).toEqual([
      { label: "Per run", value: "$3.29" },
      { label: "Codex tokens", value: "3M" },
      { label: "Unpriced tokens", value: "5M" },
    ]);
  });

  it("orders by all logs, then by the week", () => {
    const loops = [loop({ loop: "a", costUsd: 1, last7d: 0 }), loop({ loop: "b", costUsd: 1, last7d: 1 }), loop({ loop: "c", costUsd: 2 })];
    expect(loopsByCost(loops).map((each) => each.loop)).toEqual(["c", "b", "a"]);
    expect(loops.map((each) => each.loop)).toEqual(["a", "b", "c"]);
  });
});

describe("projects", () => {
  it("leads with the week", () => {
    const acme = project("acme-web", 270, 400);
    expect(projectRow(acme)).toEqual({ key: "acme-web", value: "$270.00", facts: ["$58.83 in 24 hours", "$11.12 in 5 hours"] });
    expect(projectSheet(acme)).toEqual([
      { label: "Last 5 hours", value: "$11.12" },
      { label: "Last 24 hours", value: "$58.83" },
      { label: "Last 7 days", value: "$270.00" },
      { label: "All logs", value: "$400.00" },
    ]);
  });

  it("orders by the week, then by all logs", () => {
    const projects = [project("a", 1, 1), project("b", 1, 2), project("c", 2, 2)];
    expect(projectsByCost(projects).map((each) => each.project)).toEqual(["c", "b", "a"]);
    expect(projects.map((each) => each.project)).toEqual(["a", "b", "c"]);
  });
});

describe("models and days", () => {
  const daily: DailySpendView[] = [
    { date: "2026-11-30", models: [model("claude-opus-5", 0, 1_000)] },
    { date: "2026-12-01", models: [model("gpt-5", null, 44_000_000)] },
    { date: TODAY, models: [model("claude-opus-5", 30, 390_000_000), model("claude-haiku-5", 10, 2_000_000), model("gpt-5", null, 1_000_000)] },
  ];
  const ov = spendOverview(daily, 7, TODAY);
  const [today, unpriced, free] = ov.activeDays;

  it("gives a model its share of the cost, or says it reported none", () => {
    expect(ov.models.map((each) => modelRow(each, ov))).toEqual([
      { key: "claude:claude-opus-5", value: "$30.00", facts: ["75.0% of cost", "390M tokens"] },
      { key: "claude:claude-haiku-5", value: "$10.00", facts: ["25.0% of cost", "2M tokens"] },
      { key: "codex:gpt-5", value: "no cost reported", facts: ["45M tokens"] },
    ]);
  });

  it("gives a day its total, or says that none was reported", () => {
    expect(dayRow(today!)).toEqual({ key: TODAY, value: "$40.00", facts: ["393M tokens"] });
    expect(dayRow(unpriced!)).toEqual({ key: "2026-12-01", value: "no cost reported", facts: ["44M tokens"] });
    expect(dayRow(free!)).toEqual({ key: "2026-11-30", value: "no cost reported", facts: ["1k tokens"] });
  });

  it("lists every provider of the range in a day's sheet", () => {
    expect(daySheet(today!, ov)).toEqual([
      { label: "Claude", value: "$40.00" },
      { label: "Codex", value: "1M tokens" },
      { label: "Total", value: "$40.00" },
      { label: "Tokens", value: "393M" },
    ]);
    expect(daySheet(unpriced!, ov)).toEqual([
      { label: "Claude", value: "$0.000" },
      { label: "Codex", value: "44M tokens" },
      { label: "Total", value: "no cost reported" },
      { label: "Tokens", value: "44M" },
    ]);
  });
});

describe("phoneCaption", () => {
  it.each([
    ["tasks", "All logs"],
    ["loops", "All logs"],
    ["projects", "Last 7 days"],
    ["models", "Last 30 days"],
    ["days", "Last 30 days"],
  ] as const)("says what time %s cover", (tab, caption) => {
    expect(phoneCaption(tab, 30)).toBe(caption);
  });
});

describe("phonePage", () => {
  const fewer = { text: "Show fewer", next: 5 };
  it.each([
    [0, 5, 0, null],
    [5, 5, 5, null],
    [6, 5, 5, { text: "Show all 6", next: 55 }],
    [6, 55, 6, fewer],
    [50, 5, 5, { text: "Show all 50", next: 55 }],
    [55, 5, 5, { text: "Show all 55", next: 55 }],
    [55, 55, 55, fewer],
    [56, 5, 5, { text: "Show 50 more", next: 55 }],
    [56, 55, 55, { text: "Show all 56", next: 105 }],
    [120, 55, 55, { text: "Show 50 more", next: 105 }],
    [120, 105, 105, { text: "Show all 120", next: 155 }],
    [120, 155, 120, fewer],
    // The list shrank under an open limit, then grew past it.
    [30, 155, 30, fewer],
    [4, 155, 4, null],
    [162, 155, 155, { text: "Show all 162", next: 205 }],
  ])("draws a list of %i at a limit of %i", (total, limit, shown, button) => {
    expect(phonePage(total, limit)).toEqual({ shown, button });
  });
});
