/**
 * The Automations page's decisions, pure so they are pinned in node: how a
 * cron line reads as a sentence and maps to the dialog's presets and back,
 * the templates, how the list is filtered, grouped and counted, how the
 * dialog's draft becomes the spec `POST /api/automations` takes, and what the
 * phone's sheet says and does about the fields it folds away (#1046).
 *
 * The scheduler is the harness's (`automations.ts`): it alone decides when a
 * slot is due, so nothing here computes a next run — the page shows the one
 * the CLI printed. The presets only write and read five-field cron lines the
 * CLI parses; anything they cannot read is shown as Custom, untouched.
 */
import {
  AUTOMATION_NAME_MAX,
  AUTOMATION_PROMPT_MAX,
  type AutomationActionView,
  type AutomationLoopOpView,
  type AutomationRunStatusView,
  type AutomationRunView,
  type AutomationRunnerView,
  type AutomationSpecView,
  type AutomationView,
  type AutomationsView,
} from "../contracts";
import { browserTimeZone } from "./host-settings-model";

/** A run's colour, in the shell's tone names (`shell-parts.tsx`'s `Tone`, which a node test cannot import). */
export type RunTone = "good" | "warn" | "bad" | "info" | "neutral";

/* -------------------------------------------------------------- schedules */

export const SCHEDULE_PRESETS = ["hourly", "daily", "weekdays", "weekly", "custom"] as const;
export type SchedulePreset = (typeof SCHEDULE_PRESETS)[number];

export const PRESET_LABELS: Record<SchedulePreset, string> = {
  hourly: "Hourly",
  daily: "Daily",
  weekdays: "Weekdays",
  weekly: "Weekly",
  custom: "Custom (cron)",
};

/** Cron's day numbers, Sunday first. */
export const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

/** The dialog's schedule fields; `cron` is what Custom edits and what any other preset was read from. */
export interface ScheduleForm {
  preset: SchedulePreset;
  hour: number;
  minute: number;
  /** 0 = Sunday, for Weekly. */
  weekday: number;
  cron: string;
}

const NUMBER = /^\d{1,2}$/;

function field(value: string, max: number): number | null {
  if (!NUMBER.test(value)) return null;
  const n = Number(value);
  return n <= max ? n : null;
}

/** Read a cron line as one of the presets, or as Custom when it is anything else. */
export function scheduleFormOf(cron: string): ScheduleForm {
  const text = cron.trim().replace(/\s+/g, " ");
  const custom: ScheduleForm = { preset: "custom", hour: 9, minute: 0, weekday: 1, cron: text };
  const parts = text.split(" ");
  if (parts.length !== 5) return custom;
  const [m, h, dom, mon, dow] = parts as [string, string, string, string, string];
  const minute = field(m, 59);
  if (minute === null || dom !== "*" || mon !== "*") return custom;
  if (h === "*" && dow === "*") return { ...custom, preset: "hourly", minute };
  const hour = field(h, 23);
  if (hour === null) return custom;
  if (dow === "*") return { ...custom, preset: "daily", hour, minute };
  if (dow === "1-5") return { ...custom, preset: "weekdays", hour, minute };
  const day = field(dow, 7);
  // Cron reads both 0 and 7 as Sunday.
  if (day !== null) return { ...custom, preset: "weekly", hour, minute, weekday: day % 7 };
  return custom;
}

/** The cron line a schedule form stands for. */
export function cronOf(form: ScheduleForm): string {
  const { hour, minute } = form;
  switch (form.preset) {
    case "hourly":
      return `${minute} * * * *`;
    case "daily":
      return `${minute} ${hour} * * *`;
    case "weekdays":
      return `${minute} ${hour} * * 1-5`;
    case "weekly":
      return `${minute} ${hour} * * ${form.weekday}`;
    case "custom":
      return form.cron.trim().replace(/\s+/g, " ");
  }
}

/** `9:00 AM`, `6:30 PM`: the clock the operator reads. */
export function clockOf(hour: number, minute: number): string {
  const suffix = hour < 12 ? "AM" : "PM";
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return `${twelve}:${String(minute).padStart(2, "0")} ${suffix}`;
}

/** A schedule as one line: `Weekdays at 9:00 AM`, `Sundays at 6:00 PM`, `Hourly at :15`. */
export function describeSchedule(cron: string): string {
  const form = scheduleFormOf(cron);
  const at = clockOf(form.hour, form.minute);
  switch (form.preset) {
    case "hourly":
      return form.minute === 0 ? "Every hour" : `Hourly at :${String(form.minute).padStart(2, "0")}`;
    case "daily":
      return `Daily at ${at}`;
    case "weekdays":
      return `Weekdays at ${at}`;
    case "weekly":
      return `${WEEKDAY_NAMES[form.weekday]}s at ${at}`;
    case "custom":
      return form.cron === "" ? "No schedule" : `Cron ${form.cron}`;
  }
}

/** Whether a Custom line has the five fields of cron; the CLI judges the rest. */
export const cronShapeOk = (cron: string): boolean => cron.trim().split(/\s+/).length === 5;

/* ----------------------------------------------------------------- labels */

export const LOOP_OP_LABELS: Record<AutomationLoopOpView, string> = {
  start: "Start loops",
  stop: "Stop loops",
  pause: "Pause loops",
  resume: "Resume loops",
  sleep: "Sleep project",
  wake: "Wake project",
};

/** What the op does, under the select: each acts at the loop's next boundary but start. */
export const LOOP_OP_HINTS: Record<AutomationLoopOpView, string> = {
  start: "Runs each loop's start.sh; a loop already running is left alone.",
  stop: "Each loop finishes its iteration, then stops.",
  pause: "Each loop holds at its next boundary until resumed.",
  resume: "Releases a pause.",
  sleep: "Every loop of the project stands down at its next boundary.",
  wake: "Clears the project's sleep; its loops go on.",
};

export const RUNNER_LABELS: Record<AutomationRunnerView, string> = { claude: "Claude", codex: "Codex" };

export function actionLabel(action: AutomationActionView): string {
  if (action.kind === "prompt") return `Prompt · ${RUNNER_LABELS[action.runner]}`;
  const label = LOOP_OP_LABELS[action.op];
  const scoped = action.op !== "sleep" && action.op !== "wake" && action.loops.length > 0;
  return scoped ? `${label} · ${action.loops.join(", ")}` : label;
}

export const ALL_PROJECTS_LABEL = "All projects";
export const projectLabel = (project: string | null): string => project ?? ALL_PROJECTS_LABEL;

export const RUN_STATUS_LABELS: Record<AutomationRunStatusView, string> = {
  running: "Running",
  done: "Done",
  failed: "Failed",
  skipped: "Skipped",
  missed: "Missed",
};

export const RUN_STATUS_TONES: Record<AutomationRunStatusView, RunTone> = {
  running: "info",
  done: "good",
  failed: "bad",
  skipped: "neutral",
  missed: "warn",
};

/** A prompt run's worktrees: Kept while any is on disk, Removed once all are gone, — for none. */
export function workspaceLabel(run: AutomationRunView): string {
  if (run.workspaces.length === 0) return "—";
  return run.workspaces.some((entry) => !entry.removed) ? "Kept" : "Removed";
}

/* ------------------------------------------------------------------- time */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** `in 3h`, `2d ago`, `just now`: coarse on purpose, the table has the date on hover. */
export function relativeTime(iso: string | null, nowMs: number): string {
  if (iso === null) return "—";
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "—";
  const delta = at - nowMs;
  const span = Math.abs(delta);
  if (span < MINUTE) return delta >= 0 ? "in under a minute" : "just now";
  const amount = span < HOUR ? `${Math.round(span / MINUTE)}m` : span < DAY ? `${Math.round(span / HOUR)}h` : `${Math.round(span / DAY)}d`;
  return delta >= 0 ? `in ${amount}` : `${amount} ago`;
}

/** The Next run cell: the CLI's next slot, or why there is none. */
export function nextRunLabel(automation: AutomationView, nowMs: number): string {
  if (!automation.enabled) return "Paused";
  if (automation.nextRunAt === null) return "Not scheduled";
  return relativeTime(automation.nextRunAt, nowMs);
}

/** The Last run cell: `Done 2d ago`, or `Never`. */
export function lastRunLabel(run: AutomationRunView | null, nowMs: number): string {
  if (run === null) return "Never";
  const at = run.endedAt ?? run.startedAt ?? run.scheduledFor;
  return `${RUN_STATUS_LABELS[run.status]} ${relativeTime(at, nowMs)}`;
}

/* -------------------------------------------------------- lists and stats */

/**
 * Which automations the page shows: every one, the factory-wide ones only, or
 * one project's — which include the factory-wide ones, since those reach it too.
 */
export type ScopeFilter = { kind: "every" } | { kind: "global" } | { kind: "project"; project: string };

export function scopeFilterOf(value: string): ScopeFilter {
  if (value === "every") return { kind: "every" };
  if (value === "global") return { kind: "global" };
  return { kind: "project", project: value.replace(/^project:/, "") };
}

export function scopeFilterValue(filter: ScopeFilter): string {
  return filter.kind === "project" ? `project:${filter.project}` : filter.kind;
}

function inScope(project: string | null, filter: ScopeFilter): boolean {
  if (filter.kind === "every") return true;
  if (filter.kind === "global") return project === null;
  return project === null || project === filter.project;
}

const matches = (query: string, ...texts: string[]): boolean => {
  const needle = query.trim().toLowerCase();
  return needle === "" || texts.some((text) => text.toLowerCase().includes(needle));
};

export function filterAutomations(automations: readonly AutomationView[], filter: ScopeFilter, query: string): AutomationView[] {
  return automations.filter(
    (automation) =>
      inScope(automation.project, filter) &&
      matches(
        query,
        automation.name,
        projectLabel(automation.project),
        actionLabel(automation.action),
        automation.action.kind === "prompt" ? automation.action.prompt : "",
      ),
  );
}

/** The runs of the automations in scope; a run whose automation is gone is shown under every scope. */
export function filterRuns(
  runs: readonly AutomationRunView[],
  automations: readonly AutomationView[],
  filter: ScopeFilter,
  query: string,
): AutomationRunView[] {
  const automationOf = new Map(automations.map((automation) => [automation.id, automation]));
  return runs.filter((run) => {
    const known = automationOf.get(run.automationId);
    if (known !== undefined && !inScope(known.project, filter)) return false;
    // A run keeps the name its automation had then; after a rename the new one finds it too.
    return matches(query, run.automationName, known?.name ?? "", run.summary, `#${run.number}`, RUN_STATUS_LABELS[run.status]);
  });
}

export interface AutomationGroup {
  title: "Active" | "Paused";
  automations: AutomationView[];
}

const byName = (a: AutomationView, b: AutomationView): number => a.name.localeCompare(b.name);

/** Unscheduled ones last; two of those subtract to NaN, which falls through to the name. */
const soonest = (a: AutomationView, b: AutomationView): number =>
  (a.nextRunAt === null ? Infinity : Date.parse(a.nextRunAt)) - (b.nextRunAt === null ? Infinity : Date.parse(b.nextRunAt)) || byName(a, b);

/** Active before Paused, each soonest-next-run first (paused: by name); an empty group is left out. */
export function groupAutomations(automations: readonly AutomationView[]): AutomationGroup[] {
  const active = automations.filter((automation) => automation.enabled).sort(soonest);
  const paused = automations.filter((automation) => !automation.enabled).sort(byName);
  const groups: AutomationGroup[] = [];
  if (active.length > 0) groups.push({ title: "Active", automations: active });
  if (paused.length > 0) groups.push({ title: "Paused", automations: paused });
  return groups;
}

export interface RunStats {
  done24h: number;
  failed24h: number;
  done7d: number;
  failed7d: number;
}

/** The Runs tab's four cards, counted by the phone's rule (`inRunCounter`) so the two never disagree. */
export function runStats(runs: readonly AutomationRunView[], nowMs: number): RunStats {
  const count = (id: RunCounterId): number => runs.filter((run) => inRunCounter(run, id, nowMs)).length;
  return { done24h: count("done24h"), failed24h: count("failed24h"), done7d: count("done7d"), failed7d: count("failed7d") };
}

/* --- the phone's lists (#1047) */

/** The host could not list its automations: it then answers with a problem and nothing else, which is not "there are none". */
export const listUnread = (view: AutomationsView): boolean => view.problem !== null && view.automations.length === 0 && view.runs.length === 0;

export type AutomationCounterId = "failed" | "running" | "missed" | "active" | "paused";

const AUTOMATION_COUNTERS: readonly { id: AutomationCounterId; label: string }[] = [
  { id: "failed", label: "failed" },
  { id: "running", label: "running" },
  { id: "missed", label: "missed" },
  { id: "active", label: "active" },
  { id: "paused", label: "paused" },
];

/** Whether a counter counts this automation: the one rule for its number and for what choosing it leaves. */
export function inAutomationCounter(automation: AutomationView, id: AutomationCounterId): boolean {
  switch (id) {
    // A paused automation has nothing to fix now.
    case "failed":
    case "missed":
      return automation.enabled && automation.lastRun?.status === id;
    // Run now works on a paused one too.
    case "running":
      return automation.lastRun?.status === "running";
    case "active":
      return automation.enabled;
    case "paused":
      return !automation.enabled;
  }
}

/** The strip over the phone's automations; zeros stay in, the strip drops them. */
export function automationCounters(automations: readonly AutomationView[]): { id: AutomationCounterId; count: number; label: string }[] {
  return AUTOMATION_COUNTERS.map(({ id, label }) => ({
    id,
    count: automations.filter((automation) => inAutomationCounter(automation, id)).length,
    label,
  }));
}

const urgency = ({ lastRun }: AutomationView): number => (lastRun?.status === "failed" ? 0 : lastRun?.status === "missed" ? 1 : 2);

/** What the chosen counter counts, or all: active ones whose last run failed first, then missed, then soonest; paused by name. */
export function phoneAutomations(
  automations: readonly AutomationView[],
  chosen: AutomationCounterId | null,
): { active: AutomationView[]; paused: AutomationView[] } {
  const shown = automations.filter((automation) => chosen === null || inAutomationCounter(automation, chosen));
  return {
    active: shown.filter((automation) => automation.enabled).sort((a, b) => urgency(a) - urgency(b) || soonest(a, b)),
    paused: shown.filter((automation) => !automation.enabled).sort(byName),
  };
}

export type RunCounterId = "failed24h" | "failed7d" | "done24h" | "done7d";

const RUN_COUNTERS: Record<RunCounterId, { status: AutomationRunStatusView; within: number; label: string }> = {
  failed24h: { status: "failed", within: DAY, label: "failed in 24h" },
  failed7d: { status: "failed", within: 7 * DAY, label: "failed in 7d" },
  done24h: { status: "done", within: DAY, label: "done in 24h" },
  done7d: { status: "done", within: 7 * DAY, label: "done in 7d" },
};
const RUN_COUNTER_IDS: readonly RunCounterId[] = ["failed24h", "failed7d", "done24h", "done7d"];

/** Whether a counter counts this run. A run is dated by when it ended, else its slot; an unreadable date counts nowhere. */
export function inRunCounter(run: AutomationRunView, id: RunCounterId, nowMs: number): boolean {
  const { status, within } = RUN_COUNTERS[id];
  return run.status === status && nowMs - Date.parse(run.endedAt ?? run.scheduledFor) <= within;
}

export function runCounters(runs: readonly AutomationRunView[], nowMs: number): { id: RunCounterId; count: number; label: string }[] {
  const stats = runStats(runs, nowMs);
  return RUN_COUNTER_IDS.map((id) => ({ id, count: stats[id], label: RUN_COUNTERS[id].label }));
}

/** The runs the chosen counter counts, or all, in the order given (newest first). */
export function phoneRuns(runs: readonly AutomationRunView[], chosen: RunCounterId | null, nowMs: number): AutomationRunView[] {
  return runs.filter((run) => chosen === null || inRunCounter(run, chosen, nowMs));
}

/** A status mark's colour, in the phone's tone names (`quiet` where the desktop's `RunTone` says `neutral`). */
export type MarkTone = "good" | "warn" | "bad" | "info" | "quiet";

export const RUN_STATUS_MARKS: Record<AutomationRunStatusView, MarkTone> = {
  running: "info",
  done: "good",
  failed: "bad",
  skipped: "quiet",
  missed: "warn",
};

/** An automation's last run as a mark; one that never ran is quiet. */
export function lastRunMark(run: AutomationRunView | null, nowMs: number): { tone: MarkTone; label: string } {
  return { tone: run === null ? "quiet" : RUN_STATUS_MARKS[run.status], label: lastRunLabel(run, nowMs) };
}

/** The time a run is listed under, the one the desktop's table shows: its start, or its slot if it never started. */
export const runTime = (run: AutomationRunView): string => run.startedAt ?? run.scheduledFor;

/* ------------------------------------------------------------ the dialog */

/** The browser's own timezone: the operator's wall clock, not one deployment's. */
export const DEFAULT_TIMEZONE = browserTimeZone();

export const GRACE_OPTIONS = [
  { minutes: 15, label: "15 minutes" },
  { minutes: 60, label: "1 hour" },
  { minutes: 240, label: "4 hours" },
  { minutes: 720, label: "12 hours" },
  { minutes: 1440, label: "24 hours" },
] as const;

export const PRECHECK_TIMEOUTS = [
  { seconds: 30, label: "30 sec" },
  { seconds: 60, label: "1 min" },
  { seconds: 300, label: "5 min" },
] as const;

/** Everything the dialog edits, as the operator types it. */
export interface AutomationDraft {
  id: string | null;
  name: string;
  /** null = every registered project. */
  project: string | null;
  kind: "loop" | "prompt";
  op: AutomationLoopOpView;
  loops: string[];
  prompt: string;
  runner: AutomationRunnerView;
  base: string;
  keepWorkspace: boolean;
  /** The repository the prompt runs in, carried through an edit; null for the home one. */
  repo: string | null;
  schedule: ScheduleForm;
  timezone: string;
  graceMinutes: number;
  precheck: string;
  precheckTimeoutSeconds: number;
  enabled: boolean;
}

export function emptyDraft(project: string | null): AutomationDraft {
  return {
    id: null,
    name: "",
    project,
    kind: "prompt",
    op: "start",
    loops: [],
    prompt: "",
    runner: "claude",
    base: "",
    keepWorkspace: false,
    repo: null,
    schedule: { preset: "weekdays", hour: 9, minute: 0, weekday: 1, cron: "0 9 * * 1-5" },
    timezone: DEFAULT_TIMEZONE,
    graceMinutes: 720,
    precheck: "",
    precheckTimeoutSeconds: 60,
    enabled: true,
  };
}

/** An existing automation, opened for editing. */
export function draftOf(automation: AutomationView): AutomationDraft {
  const base = emptyDraft(automation.project);
  const { action } = automation;
  return {
    ...base,
    id: automation.id,
    name: automation.name,
    kind: action.kind,
    ...(action.kind === "loop"
      ? { op: action.op, loops: [...action.loops] }
      : { prompt: action.prompt, runner: action.runner, base: action.base ?? "", keepWorkspace: action.keepWorkspace, repo: action.repo ?? null }),
    schedule: scheduleFormOf(automation.schedule),
    timezone: automation.timezone,
    graceMinutes: automation.graceMinutes,
    precheck: automation.precheck?.command ?? "",
    precheckTimeoutSeconds: automation.precheck?.timeoutSeconds ?? base.precheckTimeoutSeconds,
    enabled: automation.enabled,
  };
}

/**
 * What the repository picker of a prompt offers, or null where there is nothing
 * to pick: a project of one repository, and one not read yet unless the prompt
 * already names a repository, which is then never hidden (#928).
 */
export function repositoryChoices(
  repos: readonly { key: string | null; home: boolean }[] | null,
  chosen: string | null,
): { keys: string[]; home: string | null; value: string } | null {
  const home = repos?.find((repo) => repo.home)?.key ?? null;
  const keys = (repos ?? []).flatMap(({ key }) => (key === null ? [] : [key]));
  if (chosen !== null && !keys.includes(chosen)) keys.push(chosen);
  const value = chosen ?? home;
  return value === null || (keys.length < 2 && chosen === null) ? null : { keys, home, value };
}

/** The draft as the route takes it, or what is wrong with it, one sentence each. */
export function specOf(draft: AutomationDraft): { ok: true; spec: AutomationSpecView } | { ok: false; problems: string[] } {
  const problems: string[] = [];
  const name = draft.name.trim();
  if (name === "") problems.push("Name the automation.");
  if (name.length > AUTOMATION_NAME_MAX) problems.push(`Keep the name under ${AUTOMATION_NAME_MAX} characters.`);
  const prompt = draft.prompt.trim();
  if (draft.kind === "prompt" && prompt === "") problems.push("Write the prompt the agent runs.");
  if (draft.kind === "prompt" && prompt.length > AUTOMATION_PROMPT_MAX) problems.push(`Keep the prompt under ${AUTOMATION_PROMPT_MAX} characters.`);
  const schedule = cronOf(draft.schedule);
  if (!cronShapeOk(schedule)) problems.push("A cron line has five fields: minute, hour, day of month, month, day of week.");
  if (draft.timezone.trim() === "") problems.push("Name a timezone, such as Europe/Lisbon.");
  if (problems.length > 0) return { ok: false, problems };
  const takesLoops = draft.op !== "sleep" && draft.op !== "wake";
  const action: AutomationActionView =
    draft.kind === "loop"
      ? { kind: "loop", op: draft.op, loops: takesLoops ? draft.loops : [] }
      : { kind: "prompt", prompt, runner: draft.runner, base: draft.base.trim() === "" ? null : draft.base.trim(), keepWorkspace: draft.keepWorkspace };
  // The dialog drops it when the project is changed: another one has other repositories.
  if (action.kind === "prompt" && draft.repo !== null && draft.project !== null) action.repo = draft.repo;
  const precheck = draft.precheck.trim();
  return {
    ok: true,
    spec: {
      id: draft.id,
      name,
      project: draft.project,
      action,
      schedule,
      timezone: draft.timezone.trim(),
      graceMinutes: draft.graceMinutes,
      precheck: precheck === "" ? null : { command: precheck, timeoutSeconds: draft.precheckTimeoutSeconds },
      enabled: draft.enabled,
    },
  };
}

/* ----------------------------------------------- the phone's More options */

/** The folded fields in one line: `America/Santiago · 4 hours grace · no precheck`. A prompt's worktree is named only where it is not the default. */
export function moreOptionsSummary(draft: AutomationDraft): string {
  const grace = GRACE_OPTIONS.find((option) => option.minutes === draft.graceMinutes)?.label ?? `${draft.graceMinutes} minutes`;
  const timeout =
    PRECHECK_TIMEOUTS.find((option) => option.seconds === draft.precheckTimeoutSeconds)?.label ?? `${draft.precheckTimeoutSeconds} sec`;
  const parts = [
    draft.timezone.trim() || "no timezone",
    `${grace} grace`,
    draft.precheck.trim() === "" ? "no precheck" : `precheck, ${timeout}`,
  ];
  if (draft.kind === "prompt") {
    const base = draft.base.trim();
    if (base !== "") parts.push(`from ${base}`);
    if (draft.keepWorkspace) parts.push("worktree kept");
  }
  return parts.join(" · ");
}

/**
 * How `specOf`, the route (`automations-group.ts`) and the CLI
 * (`automations.ts`) word a problem with a folded field. Each is matched from
 * the message's first word: one that only quotes a project or an automation
 * named "timezone" is about another field.
 */
const MORE_OPTIONS_PROBLEMS: readonly RegExp[] = [
  /^Name a timezone,/,
  /^'.*' is not a timezone$/,
  /^'?(?:graceMinutes|precheck(?:\.timeoutSeconds)?|action\.(?:base|keepWorkspace))'? must be /,
  /^the precheck is (?:required|longer than )/,
  // The route names a field by its bare key; `command` is the precheck's.
  /^'(?:timezone|base|command)' (?:is required|is \d+ characters;|must be one line)/,
];

/** Whether a failed save is about a field inside More options, which then opens. Takes the bare message, not a notice. */
export function isMoreOptionsProblem(message: string): boolean {
  // The CLI signs what it prints, and the route passes that on as is.
  const said = message.replace(/^automations: /, "");
  return MORE_OPTIONS_PROBLEMS.some((pattern) => pattern.test(said));
}

/* -------------------------------------------------------------- templates */

export interface AutomationTemplate {
  id: string;
  category: string;
  title: string;
  description: string;
  /** What the template sets; the project and everything else stay as the draft has them. */
  apply: (draft: AutomationDraft) => AutomationDraft;
}

const at = (preset: SchedulePreset, hour: number, minute: number, weekday = 1): ScheduleForm => {
  const form: ScheduleForm = { preset, hour, minute, weekday, cron: "" };
  return { ...form, cron: cronOf(form) };
};

export const TEMPLATES: readonly AutomationTemplate[] = [
  {
    id: "weekday-start",
    category: "Loops",
    title: "Weekday loop start",
    description: "Start every loop of the project at 8:30 each weekday.",
    apply: (draft) => ({ ...draft, name: "Weekday loop start", kind: "loop", op: "start", loops: [], schedule: at("weekdays", 8, 30), graceMinutes: 240 }),
  },
  {
    id: "nightly-stop",
    category: "Loops",
    title: "Nightly loop stop",
    description: "Ask every loop to stop at its next boundary at 22:00 each weekday.",
    apply: (draft) => ({ ...draft, name: "Nightly loop stop", kind: "loop", op: "stop", loops: [], schedule: at("weekdays", 22, 0), graceMinutes: 60 }),
  },
  {
    id: "architecture-review",
    category: "Recurring review",
    title: "Weekly architecture review",
    description: "Look for deepening opportunities in the codebase every Sunday evening.",
    apply: (draft) => ({
      ...draft,
      name: "Weekly architecture review",
      kind: "prompt",
      // Spelled out rather than a skill: an interactive skill that waits for
      // a pick has nobody to answer it under an unattended run.
      prompt:
        "Survey this codebase for architecture deepening opportunities: shallow modules, leaky seams, " +
        "duplicated logic that wants one home. Write the top five, each with the files involved and a " +
        "concrete first step, to ARCHITECTURE-REVIEW.md at the repository root. Do not change any code.",
      runner: "claude",
      keepWorkspace: false,
      schedule: at("weekly", 18, 0, 0),
      graceMinutes: 720,
    }),
  },
  {
    id: "change-review",
    category: "Recurring review",
    title: "Daily change review",
    description: "Scan the last day's merged work and call out correctness, UX and test coverage risks.",
    apply: (draft) => ({
      ...draft,
      name: "Daily change review",
      kind: "prompt",
      prompt:
        "Review the work merged to the default branch in the last 24 hours. Call out correctness bugs, UX regressions and missing test coverage, most severe first, each with a file:line reference and why it matters. Change no code and open no PR.",
      runner: "claude",
      keepWorkspace: false,
      schedule: at("daily", 9, 0),
      graceMinutes: 240,
      precheck: "git log --since=24.hours --oneline origin/HEAD | grep -q .",
      precheckTimeoutSeconds: 60,
    }),
  },
  {
    id: "dependency-audit",
    category: "Repo health",
    title: "Weekly dependency audit",
    description: "Check dependencies for advisories and risky upgrades every Monday morning.",
    apply: (draft) => ({
      ...draft,
      name: "Weekly dependency audit",
      kind: "prompt",
      prompt:
        "Audit this project's dependencies: known advisories, packages several majors behind, and upgrades that look risky. Summarise what to do first and why. Change no code and open no PR.",
      runner: "claude",
      keepWorkspace: false,
      schedule: at("weekly", 9, 0, 1),
      graceMinutes: 720,
    }),
  },
];
