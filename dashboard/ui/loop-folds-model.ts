/**
 * What the phone form of a loop's page decides (#1008), without drawing it:
 * its sections in order, the one line each says while closed, and the counters
 * at its top.
 */
import type { ControlView, DoctorView, IssueHistoryView, Iteration } from "../contracts";
import { namesOf, supervisorLines, type SupervisorLine } from "./crew-model";
import { plural, type DoctorPresence } from "./doctor-model";
import { usd } from "./usage-format";

/** The sections, in the page's order. */
export const LOOP_FOLDS = [
  { id: "activity", title: "Activity" },
  { id: "issues", title: "Issues" },
  { id: "repositories", title: "Repositories" },
  { id: "plugins", title: "Plugins" },
  { id: "notifications", title: "Notifications" },
  { id: "raw-log", title: "Raw log" },
  { id: "cost", title: "Cost" },
  { id: "runs", title: "Runs" },
  { id: "control", title: "Control history" },
  { id: "run", title: "Run" },
] as const;

export type LoopFoldId = (typeof LOOP_FOLDS)[number]["id"];

/** The name a fold is remembered under: each loop of each project keeps its own. */
export const loopFoldMemory = (project: string, loop: string, id: LoopFoldId): string => `${project}-loop-${loop}-${id}`;

export interface FoldSummary {
  summary: string;
  tone?: "warn" | "bad";
  startsOpen?: boolean;
}

export const activitySummary = (steps: number, agents: number): FoldSummary => ({ summary: `${plural(steps, "step")}, ${plural(agents, "agent")}` });

export function issuesSummary(issues: readonly Pick<IssueHistoryView, "state">[]): FoldSummary {
  if (issues.length === 0) return { summary: "None yet" };
  const active = issues.filter(({ state }) => state === "active").length;
  return { summary: active === 0 ? String(issues.length) : `${issues.length}, ${active} active` };
}

/** "docs and web: no checkout, api: failed": the repositories by what they say, in the order each is first said. */
function byState(lines: readonly SupervisorLine[]): string {
  const groups = new Map<string, string[]>();
  for (const { repo, state } of lines) groups.set(state, [...(groups.get(state) ?? []), repo]);
  return [...groups].map(([state, repos]) => `${namesOf(repos)}: ${state}`).join(", ");
}

/** What is wrong when something is, else what every repository's supervisor does. */
export function repositoriesSummary(entry: Parameters<typeof supervisorLines>[0]): FoldSummary {
  const lines = supervisorLines(entry);
  const wrong = lines.filter(({ tone }) => tone === "warn" || tone === "bad");
  if (wrong.length === 0) return { summary: byState(lines), startsOpen: false };
  // One that is only not running can take work, since Start brings it back. With no
  // checkout anywhere the agent is not set up yet, which is not news to open for.
  const hasCheckout = (entry.supervisors ?? []).some(({ supervisor }) => supervisor !== "none");
  return {
    summary: byState(wrong),
    tone: wrong.some(({ tone }) => tone === "bad") ? "bad" : "warn",
    startsOpen: hasCheckout && wrong.length === lines.length,
  };
}

export interface PluginsRead {
  presence: DoctorPresence;
  view: DoctorView | null;
  /** The last request failed. */
  failed: boolean;
  /** The first diagnosis is in flight. */
  checking: boolean;
}

/** The plugins' line and how many need a fix; null when the page has no such row. */
export function pluginsSummary({ presence, view, failed, checking }: PluginsRead): (FoldSummary & { toFix: number }) | null {
  if (presence.kind === "hidden") return null;
  if (presence.kind === "remote") return { summary: `${presence.plugins}: checked on the local dashboard`, toFix: 0 };
  // A failed repair keeps the last diagnosis on screen, so what was read goes before the failure.
  if (view === null) {
    if (failed) return { summary: "Could not be checked", tone: "warn", toFix: 0 };
    return checking && presence.placeholder !== null ? { summary: "Checking…", toFix: 0 } : null;
  }
  if (view.problem !== null) return { summary: "Could not be read", tone: "warn", toFix: 0 };
  const total = view.plugins.length;
  if (total === 0) return null;
  const toFix = view.plugins.filter(({ problem, checks }) => problem !== null || checks.some(({ status }) => status === "fail")).length;
  if (toFix > 0) return { summary: `${toFix} of ${total} ${toFix === 1 ? "needs" : "need"} a fix`, tone: "warn", toFix };
  return { summary: total === 1 ? "Passed" : `All ${total} passed`, toFix };
}

/** Said by a row whose read is still out. */
export const READING_LINE = "Reading…";

/** The loop's cost, or how far its read got. */
export function costSummary(read: { costUsd: number; tasks: number } | "reading" | "failed"): FoldSummary {
  if (read === "reading") return { summary: READING_LINE };
  if (read === "failed") return { summary: "Could not be read", tone: "warn" };
  return { summary: `${usd(read.costUsd)} in all logs, ${plural(read.tasks, "task")}` };
}

/** Said by Control history on both forms of the page while there is no command. */
export const CONTROL_LINE = "commands, stops and repairs";

/** The newest command, with its age as the page's clock says it. */
export const controlSummary = (command: Pick<ControlView["commands"][number], "command" | "outcome"> | null, age: string): FoldSummary => ({
  summary: command === null ? CONTROL_LINE : `last: ${command.command} ${command.outcome}, ${age}`,
});

export interface StripFacts {
  /** How many repositories it has no checkout in. */
  missing: number;
  pluginsToFix: number;
  contextPercent: number | null;
  /** Dollars. */
  last7d: number | null;
  /** Dollars. */
  ticketCost: number | null;
  iteration: Iteration | null;
}

export interface StripItem {
  id: string;
  /** Only whether it shows, when there is a `value`. */
  count: number;
  value?: string;
  label: string;
  tone?: "warn";
  /** The section a tap goes to. */
  fold: LoopFoldId;
}

/** Every counter of the strip, those at zero too: `shownCounters` leaves them out. */
export function stripCounters({ missing, pluginsToFix, contextPercent, last7d, ticketCost, iteration }: StripFacts): StripItem[] {
  const percent = Math.round(contextPercent ?? 0);
  const index = iteration?.index ?? 0;
  const max = iteration?.max ?? null;
  return [
    { id: "missing", count: missing, label: "no checkout", tone: "warn", fold: "repositories" },
    { id: "plugins", count: pluginsToFix, label: pluginsToFix === 1 ? "plugin to fix" : "plugins to fix", tone: "warn", fold: "plugins" },
    { id: "context", count: percent, value: `${percent}%`, label: "Context", fold: "run" },
    { id: "last7d", count: last7d ?? 0, value: usd(last7d ?? 0), label: "Last 7 days", fold: "cost" },
    { id: "ticket", count: ticketCost ?? 0, value: usd(ticketCost ?? 0), label: "This ticket", fold: "cost" },
    { id: "iteration", count: index, value: max === null ? String(index) : `${index}/${max}`, label: "Iteration", fold: "run" },
  ];
}
