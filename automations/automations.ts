#!/usr/bin/env bun
/**
 * Automations: scheduled work across the factory's projects.
 *
 * An automation is a name, a scope (one registered project, or every one), a
 * five-field cron schedule in a timezone, an optional precheck, and an action:
 *
 *   - a LOOP action — start, stop, pause or resume a project's loops, or put
 *     the project to sleep and wake it. Start runs each loop's `start.sh`
 *     (idempotent: a running loop is left alone); stop, pause and resume are
 *     inbox commands the loop applies at its next boundary, the same channel
 *     the dashboard's buttons use; sleep and wake set the marker
 *     `loop/project-sleep.ts` keeps.
 *   - a PROMPT — an agent (`claude -p` under the executor's rails, or `codex
 *     exec`) run in a fresh detached worktree of the project's default branch.
 *     The worktree is removed afterwards when the agent left it clean, and
 *     kept when it holds work, when git could not say whether it does, or
 *     when the automation says to keep it. In a project with several
 *     repositories it runs in the one the automation names, else in home.
 *
 * Nothing here runs inside a loop or holds one: an automation's failure is a
 * failed run on the Runs page, never a stuck loop (house rule 1). A loop
 * action reaches a loop only through the doors an operator uses by hand.
 *
 * Where things live:
 *   $XDG_CONFIG_HOME/ralph/automations.json        the definitions
 *   $XDG_STATE_HOME/ralph/automations/state.json   per-automation cursor and counter, last tick
 *   $XDG_STATE_HOME/ralph/automations/runs/<id>.json, <id>.log   one run each
 *   $XDG_DATA_HOME/ralph/automations/<project>/<run>             a prompt run's worktree
 *
 * The definitions are the operator's work, so an edit writes back what it could
 * not read: a record that does not validate stays in its place and is named by
 * `list` and `tick`, and a file that cannot be read as a whole refuses every
 * edit until someone repairs it.
 *
 * What fires them is a systemd user timer (`install-timer`) that runs `tick`
 * every minute, so automations fire with the dashboard closed. `tick` decides
 * what is due under a lock, records each run, and hands it to a detached
 * `exec` so a long prompt never holds up the next minute's tick.
 *
 * A slot the timer reaches late — the host was asleep — still runs if it is
 * within the automation's grace; past it, the newest such slot is recorded as
 * one `missed` run and the rest are dropped. A schedule never queues a backlog.
 *
 * Usage:
 *   automations.ts list [--json]
 *   automations.ts save --json                  (an AutomationSpec on stdin)
 *   automations.ts remove --id <id> [--json]
 *   automations.ts enable|disable --id <id> [--json]
 *   automations.ts run --id <id> [--json]       run now, whatever the schedule
 *   automations.ts tick                         what the timer runs
 *   automations.ts exec --run <run-id>          one run, detached (internal)
 *   automations.ts install-timer | uninstall-timer
 *
 * Exits 0 on success, 2 for a request it refuses (with the reason on stderr),
 * 1 for a fault.
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { RALPH_HOME } from "../loop/paths";
import { cronProblem, isTimezone, latestSlotBetween, nextSlot, parseCron } from "./schedule";
import { writeInboxCommand } from "../loop/control-inbox";
import { wasRunningAt } from "../loop/process-start";
import { membershipOf } from "../projects/project-file";
import { sleep as sleepProject, sleepPathFor, wake as wakeProject } from "../loop/project-sleep";

/* ------------------------------------------------------------------ shapes */

/** Copied by `dashboard/contracts.ts`; `contract-parity.test.ts` pins the order. */
export const AUTOMATION_LOOP_OPS = ["start", "stop", "pause", "resume", "sleep", "wake"] as const;
export type LoopOp = (typeof AUTOMATION_LOOP_OPS)[number];
export const AUTOMATION_RUNNERS = ["claude", "codex"] as const;
export type Runner = (typeof AUTOMATION_RUNNERS)[number];
export const AUTOMATION_RUN_STATUSES = ["running", "done", "failed", "skipped", "missed"] as const;
export type RunStatus = (typeof AUTOMATION_RUN_STATUSES)[number];
export type Trigger = "schedule" | "manual";

export type Action =
  | { kind: "loop"; op: LoopOp; loops: string[] }
  | { kind: "prompt"; prompt: string; runner: Runner; base: string | null; keepWorkspace: boolean; /** The repository to run in, in a project with several (#922); absent for its home one. */ repo?: string };

export interface Precheck {
  command: string;
  timeoutSeconds: number;
}

export interface Automation {
  id: string;
  name: string;
  project: string | null;
  action: Action;
  schedule: string;
  timezone: string;
  graceMinutes: number;
  precheck: Precheck | null;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Run {
  id: string;
  automationId: string;
  automationName: string;
  number: number;
  trigger: Trigger;
  status: RunStatus;
  scheduledFor: string;
  startedAt: string | null;
  endedAt: string | null;
  summary: string;
  workspaces: { project: string; path: string; removed: boolean }[];
  logPath: string;
  /** The `exec` process running it, so a tick can tell a dead run from a long one. */
  pid: number | null;
  /** The automation as it stood when the run was made: an edit mid-run does not change it. */
  automation: Automation;
}

interface AutomationState {
  /** The newest slot already decided (run, missed or skipped); the next tick starts after it. */
  lastSlot: string | null;
  runs: number;
}

interface State {
  version: 1;
  lastTickAt: string | null;
  automations: Record<string, AutomationState>;
}

export const NAME_MAX = 120;
export const PROMPT_MAX = 20_000;
export const PRECHECK_TIMEOUT_MAX = 600;
export const RUNS_LISTED = 200;
/** The host's own timezone: the operator's wall clock, not one deployment's. */
export const DEFAULT_TIMEZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
/** How long one prompt run may take before it is killed and recorded as failed. */
export const PROMPT_TIMEOUT_MINUTES = 180;
const TIMER_NAME = "ralph-automations";

/* ------------------------------------------------------------------- paths */

type Env = Record<string, string | undefined>;

export interface Paths {
  config: string;
  stateDir: string;
  state: string;
  runs: string;
  lock: string;
  workspaces: string;
  projects: string;
}

export function pathsFor(env: Env = process.env): Paths {
  const home = env.HOME?.trim() || homedir();
  const config = env.XDG_CONFIG_HOME?.trim() || join(home, ".config");
  const state = env.XDG_STATE_HOME?.trim() || join(home, ".local", "state");
  const data = env.XDG_DATA_HOME?.trim() || join(home, ".local", "share");
  const stateDir = join(state, "ralph", "automations");
  return {
    config: join(config, "ralph", "automations.json"),
    stateDir,
    state: join(stateDir, "state.json"),
    runs: join(stateDir, "runs"),
    lock: join(stateDir, "lock"),
    workspaces: join(data, "ralph", "automations"),
    projects: join(config, "ralph", "projects.json"),
  };
}

/* ------------------------------------------------------------------- files */

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(temp, path);
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Hold the store's lock while `body` runs. A lock whose holder is gone, or
 * older than a minute, is taken over: a tick killed mid-write must not stop
 * every later one. Waits up to ~10s, then fails the call rather than hang.
 */
export function withLock<T>(paths: Paths, body: () => T): T {
  mkdirSync(paths.stateDir, { recursive: true });
  const deadline = Date.now() + 10_000;
  for (;;) {
    try {
      const fd = openSync(paths.lock, "wx");
      writeFileSync(fd, String(process.pid));
      closeSync(fd);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (lockIsStale(paths.lock)) {
        // Taken over by a rename, not a delete: two waiters that both judged
        // it stale race for one rename, and the loser's ENOENT sends it back
        // to waiting instead of deleting the winner's fresh lock.
        try {
          renameSync(paths.lock, `${paths.lock}.stale.${process.pid}`);
          rmSync(`${paths.lock}.stale.${process.pid}`, { force: true });
        } catch {}
        continue;
      }
      if (Date.now() > deadline) throw new Error(`the automations store is locked (${paths.lock})`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  try {
    return body();
  } finally {
    rmSync(paths.lock, { force: true });
  }
}

function lockIsStale(lock: string): boolean {
  try {
    if (Date.now() - statSync(lock).mtimeMs > 60_000) return true;
    const pid = Number(readFileSync(lock, "utf8").trim());
    return Number.isInteger(pid) && pid > 0 && !processAlive(pid);
  } catch {
    return false;
  }
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Is the `exec` that recorded `pid` at `startedAt` still running, and not a stranger that reused its number? */
function runAlive(pid: number, startedAt: string): boolean {
  return processAlive(pid) && wasRunningAt(pid, startedAt);
}

/* ------------------------------------------------------------- validation */

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const LOOP_NAME = /^[a-z][a-z0-9-]{0,39}$/;
const REPO_KEY = /^[a-z0-9][a-z0-9-]*$/;
const BRANCH = /^[A-Za-z0-9._/-]{1,200}$/;

export class Refusal extends Error {}

const refuse = (why: string): never => {
  throw new Refusal(why);
};

function text(value: unknown, what: string, max: number): string {
  if (typeof value !== "string" || value.trim() === "") refuse(`${what} is required`);
  const trimmed = (value as string).trim();
  if (trimmed.length > max) refuse(`${what} is longer than ${max} characters`);
  return trimmed;
}

function parseAction(value: unknown): Action {
  if (!isRecord(value)) return refuse("action must be an object");
  if (value.kind === "loop") {
    if (!(AUTOMATION_LOOP_OPS as readonly unknown[]).includes(value.op)) {
      refuse(`action.op must be one of ${AUTOMATION_LOOP_OPS.join(", ")}`);
    }
    const loops = value.loops ?? [];
    if (!Array.isArray(loops) || !loops.every((loop) => typeof loop === "string" && LOOP_NAME.test(loop))) {
      refuse("action.loops must be a list of loop names");
    }
    return { kind: "loop", op: value.op as LoopOp, loops: [...new Set(loops as string[])] };
  }
  if (value.kind === "prompt") {
    const runner = value.runner ?? "claude";
    if (!(AUTOMATION_RUNNERS as readonly unknown[]).includes(runner)) {
      refuse(`action.runner must be one of ${AUTOMATION_RUNNERS.join(", ")}`);
    }
    const base = value.base === null || value.base === undefined || value.base === "" ? null : value.base;
    if (base !== null && (typeof base !== "string" || !BRANCH.test(base) || base.includes(".."))) {
      refuse("action.base must be a branch name");
    }
    const repo = value.repo === null || value.repo === undefined || value.repo === "" ? null : value.repo;
    if (repo !== null && (typeof repo !== "string" || !REPO_KEY.test(repo))) refuse("action.repo must be a repository of the project");
    return {
      kind: "prompt",
      prompt: text(value.prompt, "the prompt", PROMPT_MAX),
      runner: runner as Runner,
      base: base as string | null,
      keepWorkspace: value.keepWorkspace === true,
      ...(repo === null ? {} : { repo: repo as string }),
    };
  }
  return refuse("action.kind must be loop or prompt");
}

function parsePrecheck(value: unknown): Precheck | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) return refuse("precheck must be an object or null");
  if (typeof value.command !== "string" || value.command.trim() === "") return null;
  const timeout = value.timeoutSeconds ?? 60;
  if (typeof timeout !== "number" || !Number.isInteger(timeout) || timeout < 1 || timeout > PRECHECK_TIMEOUT_MAX) {
    refuse(`precheck.timeoutSeconds must be a whole number from 1 to ${PRECHECK_TIMEOUT_MAX}`);
  }
  return { command: text(value.command, "the precheck", 2000), timeoutSeconds: timeout as number };
}

/** Narrow a spec from the page or a hand: everything checked, nothing defaulted silently but the optional. */
export function parseSpec(
  value: unknown,
  knownProjects: readonly string[],
): Omit<Automation, "id" | "createdAt" | "updatedAt"> & { id: string | null } {
  if (!isRecord(value)) return refuse("the automation must be a JSON object");
  const id = value.id === null || value.id === undefined ? null : value.id;
  if (id !== null && (typeof id !== "string" || !ID_PATTERN.test(id))) refuse("id is not an automation id");
  const project = value.project === null || value.project === undefined ? null : value.project;
  if (project !== null) {
    if (typeof project !== "string") refuse("project must be a project id or null");
    if (!knownProjects.includes(project as string)) refuse(`no registered project is called '${String(project)}'`);
  }
  const schedule = text(value.schedule, "the schedule", 120);
  const scheduleProblem = cronProblem(schedule);
  if (scheduleProblem !== null) refuse(scheduleProblem);
  const timezone = value.timezone === undefined || value.timezone === "" ? DEFAULT_TIMEZONE : value.timezone;
  if (typeof timezone !== "string" || !isTimezone(timezone)) refuse(`'${String(timezone)}' is not a timezone`);
  const grace = value.graceMinutes ?? 720;
  if (typeof grace !== "number" || !Number.isInteger(grace) || grace < 0 || grace > 7 * 24 * 60) {
    refuse("graceMinutes must be a whole number of minutes up to a week");
  }
  const action = parseAction(value.action);
  if (action.kind === "loop" && action.loops.length > 0 && project === null) {
    refuse("naming loops needs one project; an all-projects automation reaches every loop");
  }
  if (action.kind === "prompt" && action.repo !== undefined && project === null) refuse("naming a repository needs one project");
  return {
    id: id as string | null,
    name: text(value.name, "the name", NAME_MAX),
    project: project as string | null,
    action,
    schedule,
    timezone: timezone as string,
    graceMinutes: grace as number,
    precheck: parsePrecheck(value.precheck),
    enabled: value.enabled !== false,
  };
}

/**
 * A stored definition, narrowed, or why it did not validate. The reason is
 * kept because the record is: an edit writes it back untouched, and `list` and
 * the tick name it, so a person can repair it.
 */
function narrowStored(value: unknown): Automation | string {
  if (!isRecord(value)) return "it is not an object";
  if (typeof value.id !== "string") return "it has no id";
  try {
    const spec = parseSpec({ ...value }, [typeof value.project === "string" ? value.project : ""]);
    return {
      ...spec,
      id: value.id,
      createdAt: typeof value.createdAt === "string" ? value.createdAt : new Date(0).toISOString(),
      updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : new Date(0).toISOString(),
    };
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/* ------------------------------------------------------------------ store */

export interface UnreadRecord {
  id: string | null;
  name: string | null;
  reason: string;
}

/** What the definitions file holds that this code could not read. */
export interface Unread {
  file: string;
  /** Why nothing in the file could be read, or null when only `records` could not. */
  problem: string | null;
  records: UnreadRecord[];
}

interface Definitions {
  /** The file's top-level object, so a write keeps the keys it does not know. */
  top: Record<string, unknown>;
  /** Every entry as stored, in order: what a write puts back. */
  raw: unknown[];
  /** The automations that validated, each with its index in `raw`. */
  readable: { at: number; automation: Automation }[];
  unread: Unread;
}

const DEFINITIONS_VERSION = 1;

/**
 * The one reader of the definitions file. It never throws: the tick must go on
 * reaping and stamping whatever the file holds, so the callers that write ask
 * `readForEdit` instead, which refuses on a file problem.
 */
function readDefinitions(paths: Paths): Definitions {
  const file = paths.config;
  const nothing = (problem: string | null): Definitions => ({
    top: {},
    raw: [],
    readable: [],
    unread: { file, problem, records: [] },
  });
  let body: string;
  try {
    body = readFileSync(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // No file is a host with no automations yet; any other failure may hide some.
    return nothing(code === "ENOENT" ? null : `it cannot be read (${code ?? String(error)})`);
  }
  let top: unknown;
  try {
    top = JSON.parse(body);
  } catch {
    return nothing("it is not JSON");
  }
  if (isRecord(top) && typeof top.version === "number" && top.version > DEFINITIONS_VERSION) {
    return nothing(`a newer release wrote it (version ${top.version}; this one reads ${DEFINITIONS_VERSION})`);
  }
  if (!isRecord(top) || !Array.isArray(top.automations)) return nothing("it has no 'automations' list");
  const definitions: Definitions = { ...nothing(null), top, raw: top.automations };
  for (const [at, value] of definitions.raw.entries()) {
    const automation = narrowStored(value);
    if (typeof automation !== "string") {
      definitions.readable.push({ at, automation });
      continue;
    }
    const field = (name: string): string | null =>
      isRecord(value) && typeof value[name] === "string" ? value[name] : null;
    definitions.unread.records.push({ id: field("id"), name: field("name"), reason: automation });
  }
  return definitions;
}

/** The definitions for a caller about to write or run: a file nobody can read is refused, never replaced. */
function readForEdit(paths: Paths): Definitions {
  const definitions = readDefinitions(paths);
  const { file, problem } = definitions.unread;
  if (problem !== null) refuse(`cannot use ${file}: ${problem}; nothing was changed`);
  return definitions;
}

/** The readable automation called `id`; an unread one is refused with its reason, since it does exist. */
function findReadable(definitions: Definitions, id: string): Definitions["readable"][number] {
  const found = definitions.readable.find(({ automation }) => automation.id === id);
  if (found !== undefined) return found;
  const unread = definitions.unread.records.find((record) => record.id === id);
  return refuse(
    unread === undefined
      ? `no automation is called '${id}'`
      : `automation '${id}' in ${definitions.unread.file} cannot be read: ${unread.reason}`,
  );
}

function writeDefinitions(paths: Paths, { top }: Definitions, entries: unknown[]): void {
  writeJson(paths.config, { version: DEFINITIONS_VERSION, ...top, automations: entries });
}

/** `raw` with the entry at `at` changed; its top-level fields this code does not know are kept. */
function withEntry(raw: unknown[], at: number, changes: Partial<Automation>): unknown[] {
  return raw.map((entry, index) => (index === at ? { ...(entry as Record<string, unknown>), ...changes } : entry));
}

/** What could not be read, one line each: the text `list` and the tick print the same. */
function unreadLines({ file, problem, records }: Unread): string[] {
  // A hand-edited name may hold a newline; one record is one line.
  const flat = (value: string) => value.replace(/\s+/g, " ").trim();
  return [
    ...(problem === null ? [] : [`cannot use ${file}: ${problem}`]),
    ...records.map(
      ({ id, name, reason }) =>
        `unread  ${flat(id ?? "") || "(no id)"}  ${flat(name ?? "") || "(no name)"}  ${flat(reason)} (kept in ${file})`,
    ),
  ];
}

export function readState(paths: Paths): State {
  const raw = readJson(paths.state);
  const automations: Record<string, AutomationState> = {};
  if (isRecord(raw) && isRecord(raw.automations)) {
    for (const [id, entry] of Object.entries(raw.automations)) {
      if (!isRecord(entry)) continue;
      automations[id] = {
        lastSlot: typeof entry.lastSlot === "string" ? entry.lastSlot : null,
        runs: typeof entry.runs === "number" && entry.runs >= 0 ? entry.runs : 0,
      };
    }
  }
  return {
    version: 1,
    lastTickAt: isRecord(raw) && typeof raw.lastTickAt === "string" ? raw.lastTickAt : null,
    automations,
  };
}

function narrowRun(value: unknown): Run | null {
  if (!isRecord(value) || typeof value.id !== "string" || !isRecord(value.automation)) return null;
  if (!(AUTOMATION_RUN_STATUSES as readonly unknown[]).includes(value.status)) return null;
  return value as unknown as Run;
}

export function readRun(paths: Paths, id: string): Run | null {
  return narrowRun(readJson(join(paths.runs, `${id}.json`)));
}

function writeRun(paths: Paths, run: Run): void {
  writeJson(join(paths.runs, `${run.id}.json`), run);
}

export function readRuns(paths: Paths): Run[] {
  let names: string[];
  try {
    names = readdirSync(paths.runs).filter((name) => name.endsWith(".json"));
  } catch {
    return [];
  }
  return names
    .map((name) => narrowRun(readJson(join(paths.runs, name))))
    .filter((run): run is Run => run !== null)
    .sort((a, b) => (b.startedAt ?? b.scheduledFor).localeCompare(a.startedAt ?? a.scheduledFor));
}

interface ProjectEntry {
  id: string;
  path: string;
}

export function readProjects(paths: Paths): ProjectEntry[] {
  const raw = readJson(paths.projects);
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(isRecord)
    .filter((entry) => typeof entry.id === "string" && typeof entry.path === "string")
    .map((entry) => ({ id: entry.id as string, path: entry.path as string }));
}

/**
 * The repositories of a registered project: its own checkout, and in a project
 * with several (#922) the others too, home first. Throws when its project file
 * cannot be read: "stop every loop" must not pass for done with one unseen.
 */
function reposOf(project: ProjectEntry): { key: string | null; path: string }[] {
  const membership = membershipOf(project.path);
  if (membership.kind === "unreadable") throw new Error(membership.reason);
  if (membership.kind === "none" || membership.project.repos.length < 2) return [{ key: null, path: project.path }];
  const { home, repos } = membership.project;
  return [...repos].sort((a, b) => Number(b.key === home) - Number(a.key === home)).map(({ key, path }) => ({ key, path }));
}

const repoPath = (project: ProjectEntry, key: string): string | null => reposOf(project).find((repo) => repo.key === key)?.path ?? null;

/* ------------------------------------------------------------------ views */

const publicRun = ({ pid: _pid, automation: _automation, ...run }: Run) => run;

export function nextRunAt(automation: Automation, state: AutomationState | undefined, now: Date): string | null {
  if (!automation.enabled) return null;
  try {
    const last = state?.lastSlot ? new Date(state.lastSlot) : now;
    const from = last.getTime() > now.getTime() ? last : now;
    return nextSlot(parseCron(automation.schedule), automation.timezone, from)?.toISOString() ?? null;
  } catch {
    return null;
  }
}

function timerActive(): boolean {
  const result = spawnSync("systemctl", ["--user", "is-active", `${TIMER_NAME}.timer`], {
    encoding: "utf8",
    timeout: 5_000,
  });
  return result.status === 0 && result.stdout.trim() === "active";
}

export function listView(paths: Paths, now = new Date(), timer: () => boolean = timerActive) {
  const { readable, unread } = readDefinitions(paths);
  const state = readState(paths);
  const runs = readRuns(paths);
  return {
    automations: readable.map(({ automation }) => ({
      ...automation,
      nextRunAt: nextRunAt(automation, state.automations[automation.id], now),
      lastRun: (() => {
        const last = runs.find((run) => run.automationId === automation.id);
        return last === undefined ? null : publicRun(last);
      })(),
    })),
    runs: runs.slice(0, RUNS_LISTED).map(publicRun),
    timer: {
      active: timer(),
      lastTickAt: state.lastTickAt,
      installCommand: `bun ${join(RALPH_HOME, "automations", "automations.ts")} install-timer`,
    },
    unread,
  };
}

function viewOf(paths: Paths, id: string) {
  const view = listView(paths, new Date(), () => false).automations.find((automation) => automation.id === id);
  if (view === undefined) refuse(`no automation is called '${id}'`);
  return view;
}

/* ------------------------------------------------------------------ edits */

function slugFor(name: string, taken: ReadonlySet<string>): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "automation";
  let id = base;
  for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
  return id;
}

export function save(paths: Paths, input: unknown, now = new Date()): Automation {
  return withLock(paths, () => {
    // Before the spec: while the file cannot be used, that is the reason to give.
    const definitions = readForEdit(paths);
    const { raw, readable, unread } = definitions;
    const known = readProjects(paths).map((project) => project.id);
    const spec = parseSpec(input, known);
    if (spec.action.kind === "prompt" && spec.action.repo !== undefined) {
      const entry = readProjects(paths).find((project) => project.id === spec.project)!;
      if (repoPath(entry, spec.action.repo) === null) refuse(`project '${entry.id}' has no repository '${spec.action.repo}'`);
    }
    const stamp = now.toISOString();
    if (spec.id === null) {
      // An unread record still owns its id: once repaired it must not find a
      // second automation under it.
      const ids = [...readable.map(({ automation }) => automation.id), ...unread.records.map((record) => record.id)];
      const created: Automation = {
        ...spec,
        id: slugFor(spec.name, new Set(ids.filter((id) => id !== null))),
        createdAt: stamp,
        updatedAt: stamp,
      };
      writeDefinitions(paths, definitions, [...raw, created]);
      // A new automation's schedule starts now: the slot that fell due a minute
      // ago is not a missed run of something that did not exist yet.
      const state = readState(paths);
      // The counter survives a delete: a re-created automation under the same
      // slug must not mint a run id the old one already used.
      state.automations[created.id] = { lastSlot: stamp, runs: state.automations[created.id]?.runs ?? 0 };
      writeJson(paths.state, state);
      return created;
    }
    const { at, automation: previous } = findReadable(definitions, spec.id);
    const updated: Automation = { ...spec, id: previous.id, createdAt: previous.createdAt, updatedAt: stamp };
    writeDefinitions(paths, definitions, withEntry(raw, at, updated));
    const resumed = !previous.enabled && updated.enabled;
    if (resumed || previous.schedule !== updated.schedule || previous.timezone !== updated.timezone) {
      // A changed schedule, or a resumed one, starts from the edit, for the
      // same reason.
      const state = readState(paths);
      state.automations[updated.id] = { runs: state.automations[updated.id]?.runs ?? 0, lastSlot: stamp };
      writeJson(paths.state, state);
    }
    return updated;
  });
}

export function setEnabled(paths: Paths, id: string, enabled: boolean, now = new Date()): Automation {
  return withLock(paths, () => {
    const definitions = readForEdit(paths);
    const { at, automation } = findReadable(definitions, id);
    if (automation.enabled !== enabled) {
      automation.enabled = enabled;
      automation.updatedAt = now.toISOString();
      writeDefinitions(paths, definitions, withEntry(definitions.raw, at, { enabled, updatedAt: automation.updatedAt }));
      if (enabled) {
        // Resuming starts from now: the slots it slept through while paused
        // were the operator's choice, not missed runs.
        const state = readState(paths);
        state.automations[id] = { runs: state.automations[id]?.runs ?? 0, lastSlot: now.toISOString() };
        writeJson(paths.state, state);
      }
    }
    return automation;
  });
}

export function remove(paths: Paths, id: string): void {
  withLock(paths, () => {
    const definitions = readForEdit(paths);
    findReadable(definitions, id);
    // By position, not by id: an unread record may carry the same id, and it stays.
    const gone = new Set(definitions.readable.filter(({ automation }) => automation.id === id).map(({ at }) => at));
    writeDefinitions(
      paths,
      definitions,
      definitions.raw.filter((_, at) => !gone.has(at)),
    );
    // Its runs stay: they are history, and the Runs page names them by the
    // name each run carries.
  });
}

/* ------------------------------------------------------------------- tick */

function newRun(
  paths: Paths,
  state: State,
  automation: Automation,
  trigger: Trigger,
  scheduledFor: Date,
  status: RunStatus,
  summary: string,
  now = new Date(),
): Run {
  const entry = (state.automations[automation.id] ??= { lastSlot: null, runs: 0 });
  entry.runs += 1;
  // The number is for people; the suffix keeps the id unique even if the
  // counter is lost with state.json, since an inbox command is keyed on it
  // and a loop ignores an id it has already settled.
  const id = `${automation.id}-${entry.runs}-${randomBytes(3).toString("hex")}`;
  const done = status !== "running";
  const stamp = now.toISOString();
  return {
    id,
    automationId: automation.id,
    automationName: automation.name,
    number: entry.runs,
    trigger,
    status,
    scheduledFor: scheduledFor.toISOString(),
    startedAt: done ? null : stamp,
    endedAt: done ? stamp : null,
    summary,
    workspaces: [],
    logPath: join(paths.runs, `${id}.log`),
    pid: null,
    automation,
  };
}

/** How far back a tick looks for due slots: a host off for longer simply starts over. */
const LOOKBACK_MS = 8 * 24 * 60 * 60_000;

export interface TickOutcome {
  started: Run[];
  missed: Run[];
  reaped: Run[];
  unread: Unread;
}

/**
 * Decide what is due at `now`, record it, and return the runs to start. Pure
 * apart from the store: the caller spawns. Runs whose `exec` died without
 * finishing are recorded as failed first, even when another process has its
 * pid by now, so neither a crash nor a reboot leaves a run "running" for ever.
 * Definitions that cannot be read start nothing and are reported in `unread`;
 * the reaping and the tick's stamp go on without them.
 */
export function tick(
  paths: Paths,
  now = new Date(),
  alive: (pid: number, startedAt: string) => boolean = runAlive,
): TickOutcome {
  return withLock(paths, () => {
    const { readable, unread } = readDefinitions(paths);
    const outcome: TickOutcome = { started: [], missed: [], reaped: [], unread };
    for (const run of readRuns(paths)) {
      if (run.status !== "running") continue;
      const startedAt = run.startedAt ?? run.scheduledFor;
      // A run not yet handed a pid gets a minute to be picked up.
      const orphan = run.pid === null ? now.getTime() - Date.parse(startedAt) > 60_000 : !alive(run.pid, startedAt);
      if (!orphan) continue;
      // Read again: the run may have finished between the listing and now.
      const current = readRun(paths, run.id);
      if (current === null || current.status !== "running") continue;
      const reaped: Run = {
        ...current,
        status: "failed",
        endedAt: now.toISOString(),
        summary: run.summary || "the run's process ended without recording an outcome",
      };
      writeRun(paths, reaped);
      outcome.reaped.push(reaped);
    }
    const stillRunning = new Set(
      readRuns(paths)
        .filter((run) => run.status === "running")
        .map((run) => run.automationId),
    );
    const state = readState(paths);
    for (const { automation } of readable) {
      if (!automation.enabled) continue;
      const entry = (state.automations[automation.id] ??= { lastSlot: now.toISOString(), runs: 0 });
      const floor = now.getTime() - LOOKBACK_MS;
      const last = entry.lastSlot === null ? now.getTime() : Math.max(Date.parse(entry.lastSlot) || floor, floor);
      let due: { slot: Date | null; total: number };
      try {
        due = latestSlotBetween(parseCron(automation.schedule), automation.timezone, new Date(last), now);
      } catch {
        continue;
      }
      const slot = due.slot;
      if (slot === null) continue;
      entry.lastSlot = slot.toISOString();
      const lateMinutes = (now.getTime() - slot.getTime()) / 60_000;
      if (lateMinutes > automation.graceMinutes) {
        const skippedMore = due.total > 1 ? ` (and ${due.total - 1} earlier slot${due.total > 2 ? "s" : ""})` : "";
        const run = newRun(
          paths,
          state,
          automation,
          "schedule",
          slot,
          "missed",
          `the timer reached this slot ${Math.round(lateMinutes)} min late, past the ${automation.graceMinutes} min grace${skippedMore}`,
          now,
        );
        writeRun(paths, run);
        outcome.missed.push(run);
        continue;
      }
      if (stillRunning.has(automation.id)) {
        // Never two at once: a prompt that outlasts its interval would stack
        // agents on one host, and two starts of one loop race its lock.
        const run = newRun(paths, state, automation, "schedule", slot, "skipped", "skipped: the previous run is still going", now);
        writeRun(paths, run);
        outcome.missed.push(run);
        continue;
      }
      const run = newRun(paths, state, automation, "schedule", slot, "running", "", now);
      writeRun(paths, run);
      outcome.started.push(run);
    }
    pruneRuns(paths);
    state.lastTickAt = now.toISOString();
    writeJson(paths.state, state);
    return outcome;
  });
}

/** How many finished runs are kept; older ones, and their logs, are removed by the tick. */
export const RUNS_KEPT = 1000;

function pruneRuns(paths: Paths): void {
  for (const run of readRuns(paths).slice(RUNS_KEPT)) {
    if (run.status === "running") continue;
    rmSync(join(paths.runs, `${run.id}.json`), { force: true });
    rmSync(run.logPath, { force: true });
  }
}

/** Record a manual run of `id`, enabled or not; the caller spawns it. */
export function runNow(paths: Paths, id: string, now = new Date()): Run {
  return withLock(paths, () => {
    const { automation } = findReadable(readForEdit(paths), id);
    const state = readState(paths);
    const run = newRun(paths, state, automation, "manual", now, "running", "", now);
    writeRun(paths, run);
    writeJson(paths.state, state);
    return run;
  });
}

/** Start `exec` for a run, detached, so the caller (the tick, the dashboard) returns at once. */
function spawnExec(run: Run): void {
  const child = spawn(process.execPath, [join(RALPH_HOME, "automations", "automations.ts"), "exec", "--run", run.id], {
    detached: true,
    stdio: "ignore",
    env: process.env,
  });
  child.unref();
}

/* ------------------------------------------------------------------- exec */

const ts = () => new Date().toISOString();

class RunLog {
  constructor(private readonly path: string) {
    mkdirSync(dirname(path), { recursive: true });
  }
  line(message: string): void {
    appendFileSync(this.path, `[${ts()}] ${message}\n`);
  }
  block(title: string, body: string): void {
    if (body.trim() === "") return;
    appendFileSync(this.path, `--- ${title}\n${body.endsWith("\n") ? body : `${body}\n`}--- end ${title}\n`);
  }
}

interface Step {
  ok: boolean;
  summary: string;
}

/** The env a child of a run sees: no inherited loop run, no inherited project pin. */
function childEnv(extra: Env = {}): NodeJS.ProcessEnv {
  const env: Env = { ...process.env, ...extra };
  for (const name of ["RALPH_RUN_ID", "RALPH_SUPERVISOR_PID", "RALPH_STATE_ROOT", "RALPH_PROJECT", "RALPH_LOOP_NAME"]) {
    if (!(name in extra)) delete env[name];
  }
  return env as NodeJS.ProcessEnv;
}

function sh(
  command: string,
  args: string[],
  options: { cwd: string; timeoutMs: number; input?: string; env?: NodeJS.ProcessEnv },
) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    input: options.input,
    env: options.env ?? childEnv(),
    encoding: "utf8",
    timeout: options.timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    killSignal: "SIGTERM",
  });
  const timedOut = result.error !== undefined && (result.error as NodeJS.ErrnoException).code === "ETIMEDOUT";
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? (result.error?.message ?? ""),
    timedOut,
  };
}

const lastLine = (output: string): string => {
  const lines = output.split("\n").map((line) => line.trim()).filter(Boolean);
  const line = lines.at(-1) ?? "";
  return line.length > 200 ? `${line.slice(0, 197)}...` : line;
};

/** Why a command gave no answer worth reading, or null when it exited 0. */
function commandProblem(command: string, result: ReturnType<typeof sh>): string | null {
  if (result.timedOut) return `${command} timed out`;
  if (result.status === 0) return null;
  const why = lastLine(result.stderr);
  return `${command} ${result.status === null ? "did not finish" : `exited ${result.status}`}${why === "" ? "" : `: ${why}`}`;
}

export type WorktreeState = { kind: "clean" } | { kind: "work" } | { kind: "unknown"; reason: string };

/**
 * Whether a prompt run's worktree may be removed, from what git answered: the
 * commit it started at, its status and its head now. A command that failed or
 * was killed prints nothing, which reads like a clean tree, so only three good
 * answers make one; anything less is unknown, and the caller keeps the work.
 */
export function worktreeState(
  start: ReturnType<typeof sh>,
  status: ReturnType<typeof sh>,
  head: ReturnType<typeof sh>,
): WorktreeState {
  const problemOf = (command: string, result: ReturnType<typeof sh>, printsCommit: boolean): string | null =>
    commandProblem(command, result) ??
    (printsCommit && result.stdout.trim() === "" ? `${command} printed no commit` : null);
  const startProblem = problemOf("git rev-parse HEAD (before the run)", start, true);
  const statusProblem = problemOf("git status --porcelain", status, false);
  const headProblem = problemOf("git rev-parse HEAD (after the run)", head, true);
  const dirty = statusProblem === null && status.stdout.trim() !== "";
  const moved = startProblem === null && headProblem === null && head.stdout.trim() !== start.stdout.trim();
  // Work one command did see is work, whatever the others failed to say.
  if (dirty || moved) return { kind: "work" };
  const problems = [startProblem, statusProblem, headProblem].filter((problem) => problem !== null);
  return problems.length === 0 ? { kind: "clean" } : { kind: "unknown", reason: problems.join("; ") };
}

const LIST_LOOPS_TIMEOUT_MS = 15_000;

/**
 * The loops of a project: its worktrees that hold a loop record, by the name
 * each record carries. Throws when git did not list the worktrees: an empty
 * answer would record "stop every loop" as done with the loops still running.
 */
export function loopsOf(root: string, timeoutMs = LIST_LOOPS_TIMEOUT_MS): { name: string; path: string }[] {
  const result = sh("git", ["-C", root, "worktree", "list", "--porcelain"], { cwd: root, timeoutMs });
  const problem = commandProblem("git worktree list", result);
  if (problem !== null) throw new Error(problem);
  const loops: { name: string; path: string }[] = [];
  for (const line of result.stdout.split("\n")) {
    if (!line.startsWith("worktree ")) continue;
    const path = line.slice("worktree ".length);
    const record = readJson(join(path, ".ralph", "logs", "state.json"));
    const owner = isRecord(record) && isRecord(record.owner) ? record.owner.loop : null;
    if (typeof owner === "string" && owner !== "") loops.push({ name: owner, path });
  }
  return loops;
}

function loopStep(
  project: ProjectEntry,
  action: Extract<Action, { kind: "loop" }>,
  automation: Automation,
  run: Run,
  log: RunLog,
  listTimeoutMs: number,
): Step {
  const why = `automation "${automation.name}" (run #${run.number})`;
  if (action.op === "sleep" || action.op === "wake") {
    try {
      const path = sleepPathFor(project.path);
      if (action.op === "sleep") sleepProject(path, { why, by: "automation", openEnded: true });
      else wakeProject(path);
      log.line(`${project.id}: ${action.op === "sleep" ? "asleep" : "awake"}`);
      return { ok: true, summary: `${project.id} ${action.op === "sleep" ? "asleep" : "awake"}` };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log.line(`${project.id}: ${action.op} failed: ${message}`);
      return { ok: false, summary: `${project.id}: ${message}` };
    }
  }
  const all: { name: string; path: string; repo: string | null }[] = [];
  const failures: string[] = [];
  const unlisted = (where: string, error: unknown): string => {
    const summary = `${where}could not list the loops to ${action.op}: ${error instanceof Error ? error.message : String(error)}`;
    log.line(`${project.id}: ${summary}`);
    return summary;
  };
  let repos: ReturnType<typeof reposOf>;
  try {
    repos = reposOf(project);
  } catch (error) {
    return { ok: false, summary: `${project.id}: ${unlisted("", error)}` };
  }
  for (const repo of repos) {
    try {
      all.push(...loopsOf(repo.path, listTimeoutMs).map((loop) => ({ ...loop, repo: repo.key })));
    } catch (error) {
      // Caught per project, so an all-projects run still reaches the others, and
      // per repository, so one whose clone is gone does not spare its siblings' loops.
      const why = unlisted(repo.key === null ? "" : `${repo.key}: `, error);
      if (repos.length === 1) return { ok: false, summary: `${project.id}: ${why}` };
      failures.push(why);
    }
  }
  const loops = action.loops.length === 0 ? all : all.filter((loop) => action.loops.includes(loop.name));
  const unknown = action.loops.filter((name) => !all.some((loop) => loop.name === name));
  for (const name of unknown) log.line(`${project.id}: no loop called '${name}' has a worktree`);
  if (loops.length === 0) {
    const summary = `${project.id}: ${failures.length > 0 ? failures.join("; ") : `no loop to ${action.op}`}`;
    log.line(summary);
    return { ok: unknown.length === 0 && failures.length === 0, summary };
  }
  const missed = failures.length;
  for (const loop of loops) {
    const label = loop.repo === null ? loop.name : `${loop.repo}/${loop.name}`;
    if (action.op === "start") {
      const result = sh("bash", [join(RALPH_HOME, "start.sh")], {
        cwd: loop.path,
        timeoutMs: 120_000,
        // Its folder's name is not the project's, in any repository but home.
        env: childEnv({ RALPH_LOOP_NAME: loop.name, ...(loop.repo === null ? {} : { RALPH_PROJECT_ID: project.id }) }),
      });
      log.line(`${project.id}/${label}: start.sh exited ${String(result.status)}`);
      log.block(`${label} start.sh`, result.stdout + result.stderr);
      if (result.status !== 0) failures.push(`${label}: ${lastLine(result.stderr || result.stdout) || "start failed"}`);
      continue;
    }
    const command = {
      id: `automation-${run.id}-${loop.name}`.replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 120),
      command: action.op,
      loop: loop.name,
      why,
      ...(action.op === "stop" ? { stop: "completed" } : {}),
      issuedAt: ts(),
      via: "automation",
    };
    const problem = writeInboxCommand(loop.path, command);
    log.line(`${project.id}/${label}: ${problem ?? `${action.op} sent`}`);
    if (problem !== null) failures.push(`${label}: ${problem}`);
  }
  const reached = loops.length - (failures.length - missed);
  const verb = { start: "started", stop: "stop sent to", pause: "pause sent to", resume: "resume sent to" }[action.op];
  return {
    ok: failures.length === 0 && unknown.length === 0,
    summary:
      failures.length === 0
        ? `${project.id}: ${verb} ${reached} loop${reached === 1 ? "" : "s"}`
        : `${project.id}: ${failures.join("; ")}`,
  };
}

function defaultBranch(root: string): string {
  const head = sh("git", ["-C", root, "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], {
    cwd: root,
    timeoutMs: 10_000,
  });
  const name = head.stdout.trim().replace(/^origin\//, "");
  return head.status === 0 && name !== "" ? name : "main";
}

function runnerArgv(runner: Runner): { command: string; args: string[] } {
  if (runner === "codex") return { command: "codex", args: ["exec", "--full-auto", "-"] };
  // The executor's rails, as the dashboard's Fix turns run them: no prompt
  // for permissions (nobody is there to answer), the deny list still applies.
  return {
    command: "claude",
    args: [
      "-p",
      "--dangerously-skip-permissions",
      "--settings",
      join(RALPH_HOME, "runners", "claude-executor-settings.json"),
      "--output-format",
      "text",
    ],
  };
}

function promptStep(
  paths: Paths,
  project: ProjectEntry,
  action: Extract<Action, { kind: "prompt" }>,
  run: Run,
  log: RunLog,
): Step & { workspace: Run["workspaces"][number] | null } {
  const base = action.base ?? defaultBranch(project.path);
  const fetched = sh("git", ["-C", project.path, "fetch", "--quiet", "origin", base], {
    cwd: project.path,
    timeoutMs: 120_000,
  });
  if (fetched.status !== 0) log.line(`${project.id}: fetch of ${base} failed, starting from the local ref: ${lastLine(fetched.stderr)}`);
  const start = fetched.status === 0 ? `origin/${base}` : base;
  const dir = join(paths.workspaces, project.id, run.id);
  mkdirSync(dirname(dir), { recursive: true });
  const added = sh("git", ["-C", project.path, "worktree", "add", "--detach", dir, start], {
    cwd: project.path,
    timeoutMs: 120_000,
  });
  if (added.status !== 0) {
    const why = lastLine(added.stderr) || "git worktree add failed";
    log.line(`${project.id}: ${why}`);
    return { ok: false, summary: `${project.id}: ${why}`, workspace: null };
  }
  const startHead = sh("git", ["rev-parse", "HEAD"], { cwd: dir, timeoutMs: 10_000 });
  log.line(`${project.id}: worktree ${dir} at ${start} (${startHead.stdout.trim().slice(0, 8) || "commit unread"}); running ${action.runner}`);
  const { command, args } = runnerArgv(action.runner);
  const result = sh(command, args, {
    cwd: dir,
    input: action.prompt,
    timeoutMs: PROMPT_TIMEOUT_MINUTES * 60_000,
    env: childEnv({ RALPH_AUTOMATION_RUN: run.id, RALPH_AUTOMATION_PROJECT: project.id }),
  });
  log.block(`${action.runner} output`, result.stdout);
  log.block(`${action.runner} stderr`, result.stderr);
  const ok = result.status === 0;
  const why = result.timedOut
    ? `${action.runner} ran past ${PROMPT_TIMEOUT_MINUTES} min and was stopped`
    : ok
      ? lastLine(result.stdout) || "finished"
      : lastLine(result.stderr) || `${action.runner} exited ${String(result.status)}`;
  log.line(`${project.id}: ${action.runner} exited ${String(result.status)}`);

  const state = worktreeState(
    startHead,
    // Asked for by name: with `status.showUntrackedFiles=no` in a git config, a
    // new file the agent wrote would not show, and be deleted as a clean tree.
    sh("git", ["status", "--porcelain", "--untracked-files=normal"], { cwd: dir, timeoutMs: 15_000 }),
    sh("git", ["rev-parse", "HEAD"], { cwd: dir, timeoutMs: 10_000 }),
  );
  let removed = false;
  if (!action.keepWorkspace && state.kind === "clean") {
    const gone = sh("git", ["-C", project.path, "worktree", "remove", "--force", dir], {
      cwd: project.path,
      timeoutMs: 60_000,
    });
    removed = gone.status === 0;
    log.line(`${project.id}: ${removed ? "removed the clean worktree" : `could not remove the worktree: ${lastLine(gone.stderr)}`}`);
  } else {
    const because =
      state.kind === "work"
        ? " (it holds work)"
        : state.kind === "unknown"
          ? ` (could not tell whether it holds work: ${state.reason})`
          : "";
    log.line(`${project.id}: kept the worktree${because}`);
  }
  return {
    ok,
    summary: `${project.id}: ${why}`,
    workspace: { project: project.id, path: dir, removed },
  };
}

function precheckStep(precheck: Precheck, cwd: string, log: RunLog): Step {
  const result = sh("bash", ["-c", precheck.command], { cwd, timeoutMs: precheck.timeoutSeconds * 1000 });
  log.line(`precheck exited ${String(result.status)}${result.timedOut ? " (timed out)" : ""}`);
  log.block("precheck", result.stdout + result.stderr);
  if (result.status === 0) return { ok: true, summary: "" };
  const why = result.timedOut
    ? `precheck ran past ${precheck.timeoutSeconds}s`
    : lastLine(result.stdout + "\n" + result.stderr) || `precheck exited ${String(result.status)}`;
  return { ok: false, summary: `skipped: ${why}` };
}

/**
 * Carry out one recorded run, writing its outcome. Never throws: a fault is a
 * failed run. `listTimeoutMs` is how long git may take to list a project's loops.
 */
export function exec(paths: Paths, runId: string, listTimeoutMs = LIST_LOOPS_TIMEOUT_MS): Run | null {
  const recorded = readRun(paths, runId);
  if (recorded === null || recorded.status !== "running") return recorded;
  // The tick stamped the run before this process existed. Stamp it again beside
  // the pid, or the next tick would take this process for a stranger that reused it.
  const run: Run = { ...recorded, pid: process.pid, startedAt: ts() };
  writeRun(paths, run);
  const log = new RunLog(run.logPath);
  const automation = run.automation;
  log.line(`run #${run.number} of "${automation.name}" (${run.trigger}, slot ${run.scheduledFor})`);
  const finish = (status: RunStatus, summary: string): Run => {
    const done: Run = { ...run, status, summary, endedAt: ts(), pid: null };
    writeRun(paths, done);
    log.line(`${status}: ${summary}`);
    return done;
  };
  try {
    const registered = readProjects(paths);
    // Where a run happens: a prompt that names a repository runs there, its precheck too.
    const placed = (project: ProjectEntry): ProjectEntry => {
      const repo = automation.action.kind === "prompt" ? automation.action.repo : undefined;
      if (repo === undefined) return project;
      const path = repoPath(project, repo);
      if (path === null) throw new Error(`project '${project.id}' has no repository '${repo}'`);
      return { ...project, path };
    };
    const projects =
      automation.project === null ? registered : registered.filter((project) => project.id === automation.project).map(placed);
    if (projects.length === 0) {
      return finish(
        "failed",
        automation.project === null ? "no project is registered" : `project '${automation.project}' is not registered`,
      );
    }
    // The precheck asks each project on its own, in that project's checkout:
    // "anything merged today?" means something different in every repo, and
    // an all-projects automation acts only where its answer was yes.
    const steps: Step[] = [];
    const skipped: string[] = [];
    for (const project of projects) {
      if (automation.precheck !== null) {
        const check = precheckStep(automation.precheck, project.path, log);
        if (!check.ok) {
          skipped.push(`${project.id}: ${check.summary}`);
          continue;
        }
      }
      if (automation.action.kind === "loop") {
        steps.push(loopStep(project, automation.action, automation, run, log, listTimeoutMs));
      } else {
        const step = promptStep(paths, project, automation.action, run, log);
        if (step.workspace !== null) {
          run.workspaces.push(step.workspace);
          writeRun(paths, run);
        }
        steps.push(step);
      }
    }
    if (steps.length === 0) {
      return finish("skipped", projects.length === 1 ? skipped[0]!.replace(/^[^:]+: /, "") : skipped.join("; "));
    }
    const failed = steps.filter((step) => !step.ok);
    const summary = (failed.length > 0 ? failed : steps).map((step) => step.summary).join("; ");
    return finish(failed.length === 0 ? "done" : "failed", summary.length > 500 ? `${summary.slice(0, 497)}...` : summary);
  } catch (error) {
    return finish("failed", error instanceof Error ? error.message : String(error));
  }
}

/* ------------------------------------------------------------------ timer */

export function timerUnits(bun: string, script: string, path: string): { service: string; timer: string } {
  return {
    service: `[Unit]
Description=Software Factory automations: run what is due

[Service]
Type=oneshot
ExecStart=${bun} ${script} tick
# A tick hands each due run to a detached exec and returns; the default
# control-group kill would end those runs with the tick.
KillMode=process
Environment=PATH=${path.replaceAll("%", "%%")}
`,
    timer: `[Unit]
Description=Software Factory automations: tick every minute

[Timer]
OnCalendar=*-*-* *:*:00
AccuracySec=1s
Persistent=true

[Install]
WantedBy=timers.target
`,
  };
}

function installTimer(env: Env = process.env): void {
  const home = env.HOME?.trim() || homedir();
  const dir = join(env.XDG_CONFIG_HOME?.trim() || join(home, ".config"), "systemd", "user");
  mkdirSync(dir, { recursive: true });
  const units = timerUnits(process.execPath, join(RALPH_HOME, "automations", "automations.ts"), env.PATH ?? "/usr/bin:/bin");
  writeFileSync(join(dir, `${TIMER_NAME}.service`), units.service);
  writeFileSync(join(dir, `${TIMER_NAME}.timer`), units.timer);
  for (const args of [["daemon-reload"], ["enable", "--now", `${TIMER_NAME}.timer`]]) {
    const result = spawnSync("systemctl", ["--user", ...args], { encoding: "utf8", stdio: "inherit" });
    if (result.status !== 0) throw new Error(`systemctl --user ${args.join(" ")} failed`);
  }
  console.log(`installed ${join(dir, `${TIMER_NAME}.timer`)}; automations now tick every minute`);
}

function uninstallTimer(env: Env = process.env): void {
  spawnSync("systemctl", ["--user", "disable", "--now", `${TIMER_NAME}.timer`], { stdio: "inherit" });
  const home = env.HOME?.trim() || homedir();
  const dir = join(env.XDG_CONFIG_HOME?.trim() || join(home, ".config"), "systemd", "user");
  for (const name of [`${TIMER_NAME}.service`, `${TIMER_NAME}.timer`]) {
    try {
      unlinkSync(join(dir, name));
    } catch {}
  }
  spawnSync("systemctl", ["--user", "daemon-reload"], { stdio: "inherit" });
  console.log("removed the automations timer");
}

/* -------------------------------------------------------------------- cli */

function flag(argv: string[], name: string): string | null {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? null : (argv[at + 1] ?? null);
}

function requireId(argv: string[]): string {
  const id = flag(argv, "id");
  if (id === null || !ID_PATTERN.test(id)) refuse("--id <automation-id> is required");
  return id as string;
}

const USAGE =
  "usage: automations.ts list|save|remove|enable|disable|run|tick|exec|install-timer|uninstall-timer [--id <id>] [--run <run>] [--json]";

function main(argv: string[]): number {
  const paths = pathsFor();
  const [command = "list", ...rest] = argv;
  const json = rest.includes("--json");
  const print = (value: unknown, line: string) => console.log(json ? JSON.stringify(value) : line);
  switch (command) {
    case "list": {
      const view = listView(paths);
      if (json) console.log(JSON.stringify(view));
      else {
        for (const automation of view.automations) {
          console.log(
            `${automation.enabled ? "on " : "off"}  ${automation.id}  ${automation.schedule}  ${automation.project ?? "all projects"}  next ${automation.nextRunAt ?? "-"}`,
          );
        }
        for (const line of unreadLines(view.unread)) console.log(line);
        if (!view.timer.active) console.log(`the timer is not active: ${view.timer.installCommand}`);
      }
      return 0;
    }
    case "save": {
      let input: unknown;
      try {
        input = JSON.parse(readFileSync(0, "utf8"));
      } catch {
        refuse("save reads one automation as JSON on stdin");
      }
      const saved = save(paths, input);
      print({ automation: viewOf(paths, saved.id) }, `saved ${saved.id}`);
      return 0;
    }
    case "remove": {
      const id = requireId(rest);
      remove(paths, id);
      print({ removed: true }, `removed ${id}`);
      return 0;
    }
    case "enable":
    case "disable": {
      const id = requireId(rest);
      setEnabled(paths, id, command === "enable");
      print({ automation: viewOf(paths, id) }, `${command}d ${id}`);
      return 0;
    }
    case "run": {
      const run = runNow(paths, requireId(rest));
      spawnExec(run);
      print({ run: publicRun(run) }, `started ${run.id}; log: ${run.logPath}`);
      return 0;
    }
    case "tick": {
      const outcome = tick(paths);
      for (const run of outcome.started) spawnExec(run);
      for (const run of [...outcome.started, ...outcome.missed, ...outcome.reaped]) {
        console.log(`${run.status === "running" ? "started" : run.status} ${run.id}`);
      }
      for (const line of unreadLines(outcome.unread)) console.log(line);
      return 0;
    }
    case "exec": {
      const id = flag(rest, "run");
      if (id === null) refuse("--run <run-id> is required");
      const run = exec(paths, id as string);
      return run === null ? 1 : 0;
    }
    case "install-timer":
      installTimer();
      return 0;
    case "uninstall-timer":
      uninstallTimer();
      return 0;
    default:
      console.error(USAGE);
      return 64;
  }
}

if (import.meta.main) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`automations: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = error instanceof Refusal ? 2 : 1;
  }
}
