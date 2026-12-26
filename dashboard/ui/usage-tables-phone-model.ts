/**
 * What the Usage page's "Where it went" tables say on a phone (#1036): the
 * record rows, the fields of the sheet a row opens, and how much of a list is
 * drawn. The rules both widths follow (filter, order, tips) live here too, so
 * the phone and the desktop's tables never disagree. Pure.
 */
import type { AccountUsageView, LoopSpendView, StageSpendView, TaskCostView } from "../contracts";
import { matchesQuery } from "./pager-model";
import { providerOf, totalTokens, type SpendDay, type SpendModel, type SpendOverview, type SpendRange } from "./spend-model";
import { ago, compactTokens, pct, usd } from "./usage-format";
import { rangeLabel } from "./usage-limits-model";
import { providerBrand } from "./usagebar-brand";

export type BreakdownTab = "tasks" | "loops" | "projects" | "models" | "days";
export type ProjectSpend = AccountUsageView["projectSpend"][number];

/* ------------------------------------------------ rules of both widths */

/** The desktop's tip on a task with a `pending` mark, and a line of the phone's sheet. */
export const PENDING_MEANS =
  "An iteration of this task has not reported its cost yet: it is still running, or ended without a final report.";

/** The desktop's tip on a task with no issue. A tip ends without a full stop; the sheet adds it. */
export const NO_ISSUE_MEANS = "No ledger label names the issue these runs worked on";

// A number formatter, not toLocaleString: the time-format guard bans that call.
const tokenCount = new Intl.NumberFormat();

/** A token count to the last token: `1,234,567 tokens`. */
export const exactTokens = (tokens: number): string => `${tokenCount.format(tokens)} tokens`;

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

/** `3 of 12 tasks`, beside a filter. */
export const taskCountText = (matching: number, total: number): string => `${matching} of ${total} tasks`;

/** Costliest first over all logs, then over the last 7 days. */
export const loopsByCost = (loops: readonly LoopSpendView[]): LoopSpendView[] =>
  [...loops].sort((left, right) => right.costUsd - left.costUsd || right.last7d - left.last7d);

/** Costliest first over the last 7 days, then over all logs. */
export const projectsByCost = (projects: readonly ProjectSpend[]): ProjectSpend[] =>
  [...projects].sort((left, right) => right.spend.last7d - left.spend.last7d || right.spend.total - left.spend.total);

export const codexTotal = (loop: LoopSpendView): number =>
  loop.models.filter((model) => providerOf(model.model) === "codex").reduce((sum, model) => sum + totalTokens(model), 0);

/* ----------------------------------------------------------------- keys */

/** One issue in one loop, the same after a refresh that moves the task in the list. */
export const taskKey = (task: TaskCostView): string => `${task.loop}:${task.issue ?? "none"}`;
export const loopKey = (loop: LoopSpendView): string => loop.loop;
export const projectKey = (project: ProjectSpend): string => project.project;
export const modelKey = (model: SpendModel): string => `${model.provider}:${model.model}`;
export const dayKey = (day: SpendDay): string => day.date;

/** The record an open sheet is about, by key and never by index: a refresh reorders the list. Null once it is gone. */
export function recordOf<T>(records: readonly T[], keyOf: (record: T) => string, key: string | null): T | null {
  return records.find((record) => keyOf(record) === key) ?? null;
}

/* ----------------------------------------------------------------- rows */

export interface PhoneRecord {
  key: string;
  /** At the right of the first line. */
  value: string;
  /** The second line, joined by the row with " · ". */
  facts: string[];
}

const NO_COST = "no cost reported";

const counted = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`;

export function taskRow(task: TaskCostView, nowMs: number): PhoneRecord {
  return {
    key: taskKey(task),
    value: usd(task.costUsd),
    facts: [counted(task.iterations, "iteration"), ago(task.lastAt, nowMs), ...(task.unreported ? ["pending"] : [])],
  };
}

export function loopRow(loop: LoopSpendView): PhoneRecord {
  return {
    key: loopKey(loop),
    value: usd(loop.costUsd),
    facts: [
      `${usd(loop.last7d)} in 7 days`,
      counted(loop.runs, "run"),
      ...(loop.runs === 0 ? [] : [`${usd(loop.costUsd / loop.runs)} a run`]),
    ],
  };
}

export function projectRow(project: ProjectSpend): PhoneRecord {
  const { last5h, last24h, last7d } = project.spend;
  return { key: projectKey(project), value: usd(last7d), facts: [`${usd(last24h)} in 24 hours`, `${usd(last5h)} in 5 hours`] };
}

export function modelRow(model: SpendModel, ov: SpendOverview): PhoneRecord {
  const tokens = `${compactTokens(model.tokens)} tokens`;
  if (model.costUsd === null) return { key: modelKey(model), value: NO_COST, facts: [tokens] };
  const share = ov.costUsd > 0 ? model.costUsd / ov.costUsd : 0;
  return { key: modelKey(model), value: usd(model.costUsd), facts: [`${pct(share)} of cost`, tokens] };
}

/** An active day with no cost ran only on what reports none: its zero is no figure. */
const dayTotal = (day: SpendDay): string => (day.totalCost > 0 ? usd(day.totalCost) : NO_COST);

export function dayRow(day: SpendDay): PhoneRecord {
  return { key: dayKey(day), value: dayTotal(day), facts: [`${compactTokens(day.totalTokens)} tokens`] };
}

/* --------------------------------------------------------------- sheets */

export interface SheetField {
  label: string;
  value: string;
}

export interface TaskSheet {
  /** Where the cost went, costliest first; one that cost nothing stays, as in the desktop's tip. */
  stages: SheetField[];
  /** The task's own total, null at none: a model with a cost for only some of its runs is not in `unpriced`. */
  unpricedTotal: SheetField | null;
  /** Exact tokens of each model that reported no cost at all. */
  unpriced: SheetField[];
  iterations: SheetField;
  /** `at` is the instant, for the UI to print in the reader's time format. */
  lastActivity: SheetField & { at: string };
  /** What the task's marks mean, said in full because a phone has no tips. */
  meanings: string[];
}

/** Sorted on a copy: the desktop draws the report's own order. Equal costs keep it. */
const stagesByCost = (stages: readonly StageSpendView[]): StageSpendView[] =>
  [...stages].sort((left, right) => right.costUsd - left.costUsd);

export function taskSheet(task: TaskCostView, nowMs: number): TaskSheet {
  return {
    stages: stagesByCost(task.stages).map((stage) => ({ label: stage.stage, value: usd(stage.costUsd) })),
    unpricedTotal: task.unpricedTokens > 0 ? { label: "Unpriced tokens", value: compactTokens(task.unpricedTokens) } : null,
    unpriced: task.models
      .filter((model) => model.costUsd === null && totalTokens(model) > 0)
      .map((model) => ({ label: model.model, value: exactTokens(totalTokens(model)) })),
    iterations: { label: "Iterations", value: String(task.iterations) },
    lastActivity: { label: "Last activity", value: ago(task.lastAt, nowMs), at: task.lastAt },
    meanings: [...(task.unreported ? [PENDING_MEANS] : []), ...(task.issue === null ? [`${NO_ISSUE_MEANS}.`] : [])],
  };
}

/** Always all six: a sheet has the room, and a missing field would read as unknown. */
export function loopSheet(loop: LoopSpendView): SheetField[] {
  return [
    { label: "All logs", value: usd(loop.costUsd) },
    { label: "Last 7 days", value: usd(loop.last7d) },
    { label: "Runs", value: String(loop.runs) },
    { label: "Per run", value: loop.runs === 0 ? "—" : usd(loop.costUsd / loop.runs) },
    { label: "Codex tokens", value: compactTokens(codexTotal(loop)) },
    { label: "Unpriced tokens", value: compactTokens(loop.unpricedTokens) },
  ];
}

export function projectSheet({ spend }: ProjectSpend): SheetField[] {
  return [
    { label: "Last 5 hours", value: usd(spend.last5h) },
    { label: "Last 24 hours", value: usd(spend.last24h) },
    { label: "Last 7 days", value: usd(spend.last7d) },
    { label: "All logs", value: usd(spend.total) },
  ];
}

/** Every provider of the range, in the desktop's column order, then the day's totals. */
export function daySheet(day: SpendDay, ov: SpendOverview): SheetField[] {
  return [
    ...ov.providers.map((provider, index) => ({
      label: providerBrand(provider.provider).name,
      value: provider.priced ? usd(day.cost[index] ?? 0) : `${compactTokens(day.tokens[index] ?? 0)} tokens`,
    })),
    { label: "Total", value: dayTotal(day) },
    { label: "Tokens", value: compactTokens(day.totalTokens) },
  ];
}

/* --------------------------------------------------- captions and paging */

/** The time a tab's costs cover. */
export function phoneCaption(tab: BreakdownTab, range: SpendRange): string {
  if (tab === "tasks" || tab === "loops") return "All logs";
  return tab === "projects" ? "Last 7 days" : rangeLabel(range);
}

/** Rows a list opens with. */
export const FIRST_ROWS = 5;
/** Rows one tap adds at most, so none draws hundreds. */
const MORE_ROWS = 50;

export interface PhonePage {
  shown: number;
  /** `next` is the limit a tap asks for; null when there is nothing to open or fold. */
  button: { text: string; next: number } | null;
}

/**
 * How much of a list is drawn. The limit is what the reader asked for and the
 * total is what the report has now, so a refresh that changes the total needs
 * no reset. "Show all" is said only where one tap does show all.
 */
export function phonePage(total: number, limit: number): PhonePage {
  const shown = Math.min(total, Math.max(limit, FIRST_ROWS));
  if (total <= FIRST_ROWS) return { shown, button: null };
  if (shown === total) return { shown, button: { text: "Show fewer", next: FIRST_ROWS } };
  const text = total - shown > MORE_ROWS ? `Show ${MORE_ROWS} more` : `Show all ${total}`;
  return { shown, button: { text, next: shown + MORE_ROWS } };
}
