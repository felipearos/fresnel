#!/usr/bin/env bun
/**
 * The plugin host: the one place the loop hands anything to a plugin.
 *
 * The loop is complete without plugins. It records its own state, reads its
 * own control inbox and keeps its own notification record; a plugin is
 * something that wants to hear about those, or to add commands to the inbox.
 * Three hooks carry all of it:
 *
 *   on-event  every event the loop recorded durably (and a periodic `pulse`
 *             while an iteration holds a turn open), handed over as JSON.
 *   inbox     asked at every control checkpoint, before the inbox is read, so
 *             a plugin can deliver operator commands into it as files. The
 *             commands then go through the same apply-once and run fences as
 *             any other, because the core cannot tell who wrote a file.
 *   notify    an alert the loop raised, after the loop has recorded it.
 *
 * A plugin is a directory, `plugins/<name>/plugin.ts`, run as a subprocess:
 * `bun plugins/<name>/plugin.ts <hook>` with the payload on stdin. Nothing in
 * the core imports plugin code, so the core cannot come to depend on one.
 *
 * The host enforces what a plugin may do to a loop, for every plugin, so no
 * plugin has to be trusted to hold up its end:
 *
 * - **Bounded time.** A hook is killed after `RALPH_PLUGIN_TIMEOUT_SECONDS`
 *   (60 by default), and a plugin that timed out — or failed after taking
 *   `RALPH_PLUGIN_SLOW_SECONDS` (10) or more — is not offered anything else
 *   for `RALPH_PLUGIN_RETRY_SECONDS` (60), so one that hangs costs one timeout
 *   per window rather than one per event. The loop's ending and settled
 *   control commands are still offered inside the window: there is no later
 *   event to recover either into.
 * - **Output discarded.** A hook answers with one JSON line on stdout,
 *   `{"ok":true}` or `{"ok":false,"why":"…"}`; `{"ok":true,"unsent":"…"}` is a
 *   `notify` with nobody to tell, which is no failure. The host reads that and
 *   throws the rest away. Nothing a plugin prints reaches the loop's log.
 * - **Failures are the plugin's health, never the loop's.** A crash, a
 *   timeout, garbage, or a plugin's own `ok:false` is written to
 *   `.ralph/logs/plugins.json` under that plugin's name. The host never throws
 *   and every command a loop calls exits 0, so no failure path can hold, stop
 *   or fail a loop.
 *
 * A plugin runs as the loop's own user with the loop's own environment, so it
 * cannot gain a permission the loop does not have. What it may do with those
 * permissions is the plugin's own allowlist to hold.
 *
 * Which plugins are enabled: `RALPH_PLUGINS` for this run when it is set (an
 * empty value means none, and the host's list is not read). Otherwise two
 * lists together, both empty by default:
 *
 *   the project's   `plugins` in `.ralph/config.json`, or
 *                   `RALPH_PROJECT_PLUGINS`, the copy of it the supervisor
 *                   takes at start so the list is fixed for the run. Every hook.
 *   the host's      `$XDG_CONFIG_HOME/ralph/plugins.json` (else
 *                   `~/.config/ralph/plugins.json`), one list for every
 *                   project on this machine (#868). The `notify` hook only: an
 *                   alert channel is the operator's, while a plugin that hears
 *                   every event or writes commands is the project's to choose.
 *
 * A host's file that is missing or broken costs the host's names and nothing
 * else.
 *
 * Usage:
 *   plugins.ts event --event <name> [the flags `loop-state.ts record` takes]
 *   plugins.ts pulse [--watch]
 *   plugins.ts enabled
 *   plugins.ts status [--line | --json]
 *   plugins.ts host-add <name>
 *   plugins.ts host-remove <name>
 *
 * `enabled` prints the names on stdout, and where they came from on stderr.
 * `status` prints one health line, then each enabled plugin's own panel lines
 * (`plugin.ts status`) indented beneath it, then where the list came from.
 * `host-add` and `host-remove` edit the host's list. They are an operator's
 * commands, not a loop's, so they alone exit 1 when they refuse or fail.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { currentLoop } from "../frontier/next-tasks";
import { STAGES, STOP_KINDS, writeJsonAtomically, type Stage, type StopKind } from "../loop/loop-state";
import { CONFIG_RELATIVE_PATH, RALPH_HOME, projectRoot } from "../loop/paths";
import { PLUGIN_NAME, loadProjectConfig } from "../loop/project-config";

type Env = Record<string, string | undefined>;

export const PLUGIN_HOOKS = ["on-event", "inbox", "notify"] as const;
export type PluginHook = (typeof PLUGIN_HOOKS)[number];

/** Where the host records how each plugin is doing. Beside the loop's records. */
export const PLUGIN_HEALTH_RELATIVE_PATH = ".ralph/logs/plugins.json";

const DEFAULT_TIMEOUT_SECONDS = 60;
const DEFAULT_RETRY_SECONDS = 60;
const DEFAULT_PULSE_SECONDS = 30;
/** A failed answer that took at least this long is backed off from like a timeout. */
const DEFAULT_SLOW_SECONDS = 10;

const seconds = (raw: string | undefined, fallback: number): number => {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

/** The directory plugins are installed in. Overridable for tests. */
export const pluginsDir = (env: Env = process.env): string =>
  env.RALPH_PLUGINS_DIR?.trim() || join(RALPH_HOME, "plugins");

/** The installed plugins: every well-named directory holding a `plugin.ts`. */
export function availablePlugins(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((name) => PLUGIN_NAME.test(name) && existsSync(join(dir, name, "plugin.ts")))
      .sort();
  } catch {
    return [];
  }
}

/** A list as an operator types one: commas or spaces, `none` for nothing. */
export function parsePluginList(raw: string): string[] {
  const names = raw
    .split(/[\s,]+/)
    .map((name) => name.trim())
    .filter((name) => name !== "" && name !== "none");
  return [...new Set(names)];
}

/** The host's own list, for every project on this machine (#868). */
export const hostPluginsPath = (env: Env = process.env): string =>
  join(env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config"), "ralph", "plugins.json");

export interface HostPlugins {
  path: string;
  names: string[];
  status: "ok" | "missing" | "unreadable" | "malformed";
  /** Why there are no names to use, in one line. Null when there are some. */
  why: string | null;
}

/**
 * Read the host's list. Never throws: every loop on the host reads this file,
 * so a mistake in it must cost its own names and not a loop.
 */
export function readHostPlugins(env: Env = process.env): HostPlugins {
  const path = hostPluginsPath(env);
  const none = (status: HostPlugins["status"], why: string): HostPlugins => ({
    path,
    names: [],
    status,
    why: `the host's plugin list ${path} ${why}`,
  });
  let raw: string;
  try {
    // Asked before reading: opening a FIFO blocks until somebody writes to it.
    if (!statSync(path).isFile()) return none("unreadable", "is unreadable: not a regular file");
    raw = readFileSync(path, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "unknown error";
    return code === "ENOENT" ? none("missing", "is missing") : none("unreadable", `is unreadable (${code})`);
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return none("malformed", "is malformed: not valid JSON");
  }
  if (!isRecord(value)) return none("malformed", "is malformed: not a JSON object");
  if (value.version !== 1) return none("malformed", "is malformed: 'version' must be 1");
  if (!Array.isArray(value.plugins)) return none("malformed", "is malformed: 'plugins' must be an array");
  if (!value.plugins.every((name): name is string => typeof name === "string" && PLUGIN_NAME.test(name))) {
    return none("malformed", "is malformed: 'plugins' may hold only plugin names (lowercase kebab-case)");
  }
  const names = [...new Set(value.plugins)];
  return names.length === 0 ? none("ok", "names no plugin") : { path, names, status: "ok", why: null };
}

export interface EnabledPlugins {
  /** Installed and enabled, in the order they were named: the project's, then the host's. */
  names: string[];
  /** Enabled but not installed. Reported, never run. */
  unknown: string[];
  /** Where the project's part of the list came from. */
  source: "run" | "project" | "default";
  /**
   * The names only the host's list has, installed or not. They get `notify`
   * and no other hook. Absent when RALPH_PLUGINS decided, as is `hostWhy`.
   */
  hostOnly?: string[];
  /** Why the host's list gave no names, or null when it gave some. */
  hostWhy?: string | null;
}

/** The project's own list: the supervisor's copy from its start, else the config. */
function projectPlugins(root: string, env: Env): string[] {
  if (env.RALPH_PROJECT_PLUGINS !== undefined) return parsePluginList(env.RALPH_PROJECT_PLUGINS);
  try {
    return loadProjectConfig(root).plugins ?? [];
  } catch {
    // No config, or a broken one: the loop refuses to start on that itself,
    // and a display reading it must not be the thing that throws.
    return [];
  }
}

export function enabledPlugins(root: string, env: Env = process.env): EnabledPlugins {
  const installed = new Set(availablePlugins(pluginsDir(env)));
  const split = (requested: string[]): Pick<EnabledPlugins, "names" | "unknown"> => ({
    names: requested.filter((name) => installed.has(name)),
    unknown: requested.filter((name) => !installed.has(name)),
  });
  if (env.RALPH_PLUGINS !== undefined) return { ...split(parsePluginList(env.RALPH_PLUGINS)), source: "run" };
  const project = projectPlugins(root, env);
  const host = readHostPlugins(env);
  const hostOnly = host.names.filter((name) => !project.includes(name));
  return {
    ...split([...project, ...hostOnly]),
    source: project.length > 0 ? "project" : "default",
    hostOnly,
    hostWhy: host.why,
  };
}

/** Which of the enabled plugins get this hook: a host-only one gets `notify` alone. */
export function pluginsForHook(enabled: EnabledPlugins, hook: PluginHook): Pick<EnabledPlugins, "names" | "unknown"> {
  const gets = (name: string): boolean => hook === "notify" || !(enabled.hostOnly ?? []).includes(name);
  return { names: enabled.names.filter(gets), unknown: enabled.unknown.filter(gets) };
}

/* --------------------------------------------------------------------------
 * Health.
 * ----------------------------------------------------------------------- */

export interface HookHealth {
  ok: boolean;
  why: string | null;
  at: string;
}

export interface PluginDegraded {
  hook: string;
  why: string;
  at: string;
  /** Set only after a timeout: the host does not offer this plugin anything before it. */
  retryAt: string | null;
}

export interface PluginHealth {
  hooks: Partial<Record<PluginHook, HookHealth>>;
  degraded: PluginDegraded | null;
}

export interface PluginHealthRecord {
  version: 1;
  plugins: Record<string, PluginHealth>;
}

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value : null;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Read the health record back, treating every unusable file as none. */
export function parsePluginHealth(raw: string): PluginHealthRecord | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.plugins)) return null;
  const plugins: Record<string, PluginHealth> = {};
  for (const [name, row] of Object.entries(value.plugins)) {
    if (!isRecord(row)) continue;
    const hooks: PluginHealth["hooks"] = {};
    if (isRecord(row.hooks)) {
      for (const hook of PLUGIN_HOOKS) {
        const entry = row.hooks[hook];
        if (isRecord(entry) && typeof entry.ok === "boolean") {
          hooks[hook] = { ok: entry.ok, why: text(entry.why), at: text(entry.at) ?? "" };
        }
      }
    }
    const degraded = isRecord(row.degraded) && text(row.degraded.why) !== null
      ? {
          hook: text(row.degraded.hook) ?? "",
          why: text(row.degraded.why)!,
          at: text(row.degraded.at) ?? "",
          retryAt: text(row.degraded.retryAt),
        }
      : null;
    plugins[name] = { hooks, degraded };
  }
  return { version: 1, plugins };
}

export function readHealth(root: string): PluginHealthRecord {
  const path = join(root, PLUGIN_HEALTH_RELATIVE_PATH);
  try {
    return parsePluginHealth(readFileSync(path, "utf8")) ?? { version: 1, plugins: {} };
  } catch {
    return { version: 1, plugins: {} };
  }
}

/**
 * Record one hook's answer. Read-modify-write, and deliberately unlocked: two
 * writers racing (the pulse watcher beside a foreground event) can lose one
 * health line, which the next answer rewrites. A lock here would be one more
 * thing a plugin failure could hold a loop on.
 */
function recordHealth(root: string, plugin: string, hook: PluginHook, answer: Answer, nowIso: string, env: Env): void {
  try {
    const record = readHealth(root);
    const previous = record.plugins[plugin] ?? { hooks: {}, degraded: null };
    const hooks = { ...previous.hooks, [hook]: { ok: answer.ok, why: answer.ok ? null : answer.why, at: nowIso } };
    const degraded: PluginDegraded | null = answer.ok
      ? null
      : {
          hook,
          why: answer.why,
          at: nowIso,
          retryAt: answer.slow
            ? new Date(Date.parse(nowIso) + seconds(env.RALPH_PLUGIN_RETRY_SECONDS, DEFAULT_RETRY_SECONDS) * 1000).toISOString()
            : null,
        };
    record.plugins[plugin] = { hooks, degraded };
    writeJsonAtomically(join(root, PLUGIN_HEALTH_RELATIVE_PATH), record);
  } catch {
    // Health that cannot be written is a missing line on a panel, never a
    // failed loop.
  }
}

/**
 * End the host's back-off window for one plugin, so its next hook runs.
 *
 * The degraded reason is kept: nothing has shown the plugin well yet, and its
 * next answer rewrites the line either way. Only the doctor calls this, after
 * a repair it recorded, since a repair is new evidence the window predates.
 */
export function endBackoff(root: string, plugin: string): boolean {
  try {
    const record = readHealth(root);
    const degraded = record.plugins[plugin]?.degraded ?? null;
    if (degraded?.retryAt == null) return false;
    record.plugins[plugin] = { ...record.plugins[plugin]!, degraded: { ...degraded, retryAt: null } };
    writeJsonAtomically(join(root, PLUGIN_HEALTH_RELATIVE_PATH), record);
    return true;
  } catch {
    return false;
  }
}

/** One line for a panel: which plugins are on, and whether each is well. */
export function healthLine(record: PluginHealthRecord | null, enabled: string[], unknown: string[] = []): string {
  if (enabled.length === 0 && unknown.length === 0) return "Plugins: none enabled";
  const parts = enabled.map((name) => {
    const degraded = record?.plugins[name]?.degraded ?? null;
    if (degraded === null) return `${name} ok`;
    const retry = degraded.retryAt === null ? "" : ` (backing off until ${degraded.retryAt})`;
    return `${name} degraded (${degraded.hook}) — ${degraded.why}${retry}`;
  });
  for (const name of unknown) parts.push(`${name} not installed`);
  return `Plugins: ${parts.join("; ")}`;
}

/* --------------------------------------------------------------------------
 * Running a hook.
 * ----------------------------------------------------------------------- */

interface Answer {
  ok: boolean;
  why: string;
  /** With `ok`: why there was nobody to send it to. */
  unsent?: string;
  /** It cost the caller its timeout; back off from it. */
  slow: boolean;
}

/** The last line of stdout that is a hook answer, or null. */
function answerFrom(stdout: string): Record<string, unknown> | null {
  const lines = stdout.split("\n").map((line) => line.trim()).filter((line) => line !== "");
  const last = lines[lines.length - 1];
  if (last === undefined) return null;
  try {
    const value: unknown = JSON.parse(last);
    return isRecord(value) && typeof value.ok === "boolean" ? value : null;
  } catch {
    return null;
  }
}

/** The Bun that runs a plugin: this one, when the host itself runs under Bun. */
const bun = (): string => ("bun" in process.versions ? process.execPath : "bun");

/** A plugin's answer, and the whole JSON line it answered with when it was one. */
export interface PluginRun extends Answer {
  value: Record<string, unknown> | null;
}

/**
 * Run `plugin.ts <command>` with `payload` on stdin, bounded by `timeoutMs`.
 *
 * The one place a plugin subprocess is spawned for anything that answers: the
 * three hooks, and the doctor (`plugins/plugin-doctor.ts`). stderr is discarded at the
 * source and stdout is read for the answer line only.
 */
export function runPlugin(
  root: string,
  plugin: string,
  command: string,
  payload: unknown,
  env: Env,
  timeoutMs: number,
): PluginRun {
  const entry = join(pluginsDir(env), plugin, "plugin.ts");
  const started = Date.now();
  // A failure that cost the caller real time is backed off from, whatever
  // shape it took: a plugin that fails after 59s would otherwise cost 59s on
  // every event without ever timing out.
  const slowed = (): boolean =>
    Date.now() - started >= seconds(env.RALPH_PLUGIN_SLOW_SECONDS, DEFAULT_SLOW_SECONDS) * 1000;
  const ran = spawnSync(bun(), [entry, command], {
    cwd: root,
    env: { ...env, RALPH_STATE_ROOT: root },
    input: JSON.stringify({ hook: command, ...(isRecord(payload) ? payload : { payload }) }),
    encoding: "utf8",
    timeout: timeoutMs,
    killSignal: "SIGKILL",
    maxBuffer: 256 * 1024,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const failure = ran.error as NodeJS.ErrnoException | undefined;
  // A plugin may end before it has read its input. The write then fails with
  // EPIPE although the process ran, so how it ended is the answer. Whether the
  // write loses that race is timing, and must not change what is recorded.
  const ended = ran.status !== null || ran.signal !== null;
  const error = failure?.code === "EPIPE" && ended ? undefined : failure;
  // A signal alone is not a timeout: the plugin may have been killed by
  // something else, long before its time was up.
  const outOfTime = ran.signal !== null && error === undefined && Date.now() - started >= timeoutMs;
  if (error?.code === "ETIMEDOUT" || outOfTime) {
    return { ok: false, why: `${command} timed out after ${timeoutMs / 1000}s`, slow: true, value: null };
  }
  if (error !== undefined) {
    return { ok: false, why: `${command} could not run (${error.code ?? error.message})`, slow: false, value: null };
  }
  if (ran.status !== 0) {
    return { ok: false, why: `${command} exited ${String(ran.status ?? ran.signal)}`, slow: slowed(), value: null };
  }
  const value = answerFrom(ran.stdout ?? "");
  if (value === null) {
    return { ok: false, why: `${command} answered with something that is not a hook answer`, slow: slowed(), value: null };
  }
  return value.ok === true
    ? { ok: true, why: "", slow: false, value }
    : { ok: false, why: text(value.why) ?? `${command} reported a problem without a reason`, slow: slowed(), value };
}

function runHook(root: string, plugin: string, hook: PluginHook, payload: unknown, env: Env): Answer {
  const timeoutMs = seconds(env.RALPH_PLUGIN_TIMEOUT_SECONDS, DEFAULT_TIMEOUT_SECONDS) * 1000;
  const { ok, why, slow, value } = runPlugin(root, plugin, hook, payload, env, timeoutMs);
  const unsent = ok ? text(value?.unsent) : null;
  return { ok, why, slow, ...(unsent === null ? {} : { unsent }) };
}

export interface HookResult {
  plugin: string;
  /** Whether the plugin was run at all (not while backing off, not when missing). */
  ran: boolean;
  ok: boolean;
  why: string | null;
  /** With `ok`: why the plugin sent it to nobody, when it said so. */
  unsent?: string;
}

export interface OfferOptions {
  env?: Env;
  /** The loop's ending: offered even to a plugin the host is backing off from. */
  urgent?: boolean;
}

/**
 * Offer one hook to every enabled plugin that gets it, in order, and record
 * how each did.
 *
 * Never throws. With no plugin enabled it returns at once, having made no
 * subprocess and written nothing.
 */
export function offer(root: string, hook: PluginHook, payload: unknown, options: OfferOptions = {}): HookResult[] {
  const env = options.env ?? process.env;
  let enabled: Pick<EnabledPlugins, "names" | "unknown">;
  try {
    enabled = pluginsForHook(enabledPlugins(root, env), hook);
  } catch {
    return [];
  }
  const results: HookResult[] = [];
  const nowIso = (): string => new Date().toISOString();
  for (const plugin of enabled.unknown) {
    const why = `plugin '${plugin}' is enabled but not installed in ${pluginsDir(env)}`;
    recordHealth(root, plugin, hook, { ok: false, why, slow: false }, nowIso(), env);
    results.push({ plugin, ran: false, ok: false, why });
  }
  for (const plugin of enabled.names) {
    try {
      const degraded = readHealth(root).plugins[plugin]?.degraded ?? null;
      if (
        !options.urgent &&
        degraded?.retryAt != null &&
        Date.parse(degraded.retryAt) > Date.now()
      ) {
        results.push({ plugin, ran: false, ok: false, why: `backing off until ${degraded.retryAt}: ${degraded.why}` });
        continue;
      }
      const answer = runHook(root, plugin, hook, payload, env);
      recordHealth(root, plugin, hook, answer, nowIso(), env);
      results.push({ plugin, ran: true, ok: answer.ok, why: answer.ok ? null : answer.why, ...(answer.unsent === undefined ? {} : { unsent: answer.unsent }) });
    } catch (error) {
      results.push({ plugin, ran: false, ok: false, why: error instanceof Error ? error.message : String(error) });
    }
  }
  // Unknown plugins come first, then installed ones in the order enabled.
  return results;
}

/* --------------------------------------------------------------------------
 * Events.
 * ----------------------------------------------------------------------- */

/**
 * One event, as every plugin receives it.
 *
 * The recorded fields are exactly the ones `loop-state.ts record` takes, so a
 * plugin sees what the durable record saw. `control` is set on the events the
 * control channel emits for each command it settles.
 */
export interface PluginEvent {
  name: string;
  at: string;
  run: string;
  loop: string;
  session: string | null;
  /** The supervisor's pid, when a supervisor emitted the event. */
  pid: number | null;
  stage?: Stage;
  iteration?: number;
  max?: number | null;
  stop?: StopKind;
  why?: string;
  detail?: string;
  control?: Record<string, unknown>;
}

function flag(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(`--${name}`);
  return index === -1 ? undefined : argv[index + 1];
}

const integer = (raw: string | undefined): number | undefined =>
  raw !== undefined && Number.isInteger(Number(raw)) ? Number(raw) : undefined;

/**
 * Build an event from `record` flags, or refuse it.
 *
 * Refused exactly where `loop-state.ts record` refuses it: an event the
 * durable record did not take is not an event that was recorded durably, and
 * a plugin must not be told about one the loop's own record does not have.
 */
export function eventFromFlags(argv: string[], env: Env, loop: string): PluginEvent | null {
  const name = flag(argv, "event");
  if (name === undefined || name.trim() === "") return null;
  const stage = flag(argv, "stage");
  const stop = flag(argv, "stop");
  if (stage !== undefined && !(STAGES as readonly string[]).includes(stage)) return null;
  if (stop !== undefined && !(STOP_KINDS as readonly string[]).includes(stop)) return null;
  const iteration = integer(flag(argv, "iteration"));
  const why = flag(argv, "why");
  const detail = flag(argv, "detail");
  const pid = integer(env.RALPH_SUPERVISOR_PID);
  return {
    name,
    at: new Date().toISOString(),
    run: env.RALPH_RUN_ID?.trim() || "adhoc",
    loop,
    session: env.RALPH_SESSION_ID?.trim() || null,
    pid: pid !== undefined && pid > 0 ? pid : null,
    ...(stage !== undefined ? { stage: stage as Stage } : {}),
    ...(iteration !== undefined ? { iteration } : {}),
    ...(iteration !== undefined || flag(argv, "max") !== undefined ? { max: integer(flag(argv, "max")) ?? null } : {}),
    ...(stop !== undefined ? { stop: stop as StopKind } : {}),
    ...(why !== undefined ? { why } : {}),
    ...(detail !== undefined ? { detail } : {}),
  };
}

/** A base event for a caller that is not relaying `record` flags. */
export function baseEvent(root: string, name: string, env: Env = process.env): PluginEvent {
  const pid = integer(env.RALPH_SUPERVISOR_PID);
  return {
    name,
    at: new Date().toISOString(),
    run: env.RALPH_RUN_ID?.trim() || "adhoc",
    loop: loopName(root, env),
    session: env.RALPH_SESSION_ID?.trim() || null,
    pid: pid !== undefined && pid > 0 ? pid : null,
  };
}

/**
 * Offer events to `on-event`. Urgent when any of them is the loop's ending or
 * a settled control command: neither is offered again, so a plugin answering
 * for one (fencing a stop, acknowledging where it was issued) would lose it
 * for good to a back-off window.
 */
export function offerEvents(root: string, events: PluginEvent[], env: Env = process.env): HookResult[] {
  if (events.length === 0) return [];
  const urgent = events.some((event) => event.stop !== undefined || event.control !== undefined);
  return offer(root, "on-event", { events }, { env, urgent });
}

function loopName(root: string, env: Env): string {
  try {
    return currentLoop(env, join(root, ".ralph/loop-name"));
  } catch {
    return env.RALPH_LOOP_NAME?.trim() || "ralph";
  }
}

/* --------------------------------------------------------------------------
 * CLI.
 * ----------------------------------------------------------------------- */

function supervisorAlive(env: Env): boolean {
  const pid = Number(env.RALPH_SUPERVISOR_PID);
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * The pulse: an `on-event` of kind `pulse` on a timer.
 *
 * `record` only fires at the boundaries around a runner's turn, and that turn
 * holds for tens of minutes; a plugin showing liveness needs something that
 * moves in between. Ends at once when nothing enabled hears events, and on the first
 * pulse after its supervisor is gone, so it never reports a dead loop as
 * working.
 */
function runPulse(root: string, argv: string[]): void {
  if (pluginsForHook(enabledPlugins(root), "on-event").names.length === 0) return;
  if (!supervisorAlive(process.env)) return;
  const pulse = (): void => {
    offerEvents(root, [baseEvent(root, "pulse")]);
  };
  pulse();
  if (!argv.includes("--watch")) return;
  const every = seconds(process.env.RALPH_PLUGIN_PULSE_SECONDS, DEFAULT_PULSE_SECONDS) * 1000;
  setInterval(() => {
    if (!supervisorAlive(process.env)) process.exit(0);
    try {
      pulse();
    } catch {
      // A missed pulse, never a dead watcher.
    }
  }, every);
}

/**
 * A plugin's own panel lines: `plugin.ts status`, bounded like a hook.
 *
 * Shown rather than discarded, because this is a display an operator asked
 * for and not a hook a loop waits on. Indented under the health line, and
 * dropped whole if the plugin cannot produce them in time.
 */
function pluginPanel(root: string, plugin: string, env: Env): string[] {
  const ran = spawnSync(bun(), [join(pluginsDir(env), plugin, "plugin.ts"), "status"], {
    cwd: root,
    env: { ...env, RALPH_STATE_ROOT: root },
    encoding: "utf8",
    timeout: 10_000,
    killSignal: "SIGKILL",
    maxBuffer: 64 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (ran.status !== 0) return [];
  return (ran.stdout ?? "")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .slice(0, 8)
    .map((line) => `  ${line}`);
}

/** Where each part of the enabled list came from, one line each. */
function originLines(enabled: EnabledPlugins, env: Env): string[] {
  const list = (names: string[]): string => (names.length === 0 ? "none" : names.join(", "));
  const all = [...enabled.names, ...enabled.unknown];
  if (enabled.source === "run") return [`from RALPH_PLUGINS for this run: ${list(all)}`];
  const hostOnly = enabled.hostOnly ?? [];
  const project = all.filter((name) => !hostOnly.includes(name));
  const taken = env.RALPH_PROJECT_PLUGINS === undefined ? "" : " (as the run started with it)";
  const host = readHostPlugins(env);
  const names = host.names.map((name) => `${name} (${hostOnly.includes(name) ? "notify only" : "already the project's"})`);
  return [
    `from ${CONFIG_RELATIVE_PATH}${taken}: ${list(project)}`,
    host.why ?? `from the host's ${host.path}: ${list(names)}`,
  ];
}

/**
 * The one line `status --line` adds about the host's list, or null. Every loop
 * prints this form at start, so a host that never made a list sees no change.
 */
function hostLine(enabled: EnabledPlugins, env: Env): string | null {
  if (enabled.source === "run") return null;
  const host = readHostPlugins(env);
  if (host.status === "malformed" || host.status === "unreadable") return host.why;
  const hostOnly = enabled.hostOnly ?? [];
  return hostOnly.length === 0 ? null : `from the host's ${host.path}, notify only: ${hostOnly.join(", ")}`;
}

function runStatus(root: string, argv: string[]): void {
  const enabled = enabledPlugins(root);
  const record = readHealth(root);
  if (argv.includes("--json")) {
    console.log(JSON.stringify({ enabled, health: record }, null, 2));
    return;
  }
  console.log(healthLine(record, enabled.names, enabled.unknown));
  const brief = argv.includes("--line");
  const added = brief ? hostLine(enabled, process.env) : null;
  if (added !== null) console.log(`  ${added}`);
  for (const name of enabled.names) {
    for (const line of pluginPanel(root, name, process.env)) console.log(line);
  }
  if (brief) return;
  for (const line of originLines(enabled, process.env)) console.log(`  ${line}`);
  for (const name of enabled.names) {
    for (const [hook, entry] of Object.entries(record.plugins[name]?.hooks ?? {})) {
      console.log(`  ${name} ${hook}: ${entry.ok ? "ok" : `failed — ${entry.why ?? "no reason"}`} at ${entry.at}`);
    }
  }
}

/**
 * Where to write the host's list. The write renames over its target, so a list
 * kept as a symlink (dotfiles) is written where it points, a target that does
 * not exist yet included, rather than replaced by a plain file.
 */
function writeTarget(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    try {
      return resolve(dirname(path), readlinkSync(path));
    } catch {
      return path;
    }
  }
}

/**
 * The host's list, to edit. One that cannot be read is refused rather than
 * started again, because writing a new one would drop the names it held.
 */
function editableHostPlugins(env: Env): HostPlugins {
  const host = readHostPlugins(env);
  if (host.status === "malformed" || host.status === "unreadable") {
    throw new Error(`${host.why}; left as it is, so fix or remove it first`);
  }
  return host;
}

/**
 * Put a name on the host's list, or take it off. `push/store.ts` calls it for
 * the plugin of its devices (#869), which need not be installed: the host
 * reports a name it does not know and carries on. Throws its refusal.
 */
export function setHostPlugin(name: string, on: boolean, env: Env = process.env): void {
  const host = editableHostPlugins(env);
  if (host.names.includes(name) === on) return;
  const plugins = on ? [...host.names, name] : host.names.filter((other) => other !== name);
  writeJsonAtomically(writeTarget(host.path), { version: 1, plugins });
}

/**
 * Add a name to the host's list, or take one out, and say what happened.
 * Throws its refusal.
 */
function editHostPlugins(command: "host-add" | "host-remove", args: string[], env: Env): string {
  const [name] = args;
  if (name === undefined || args.length !== 1) throw new Error(`usage: plugins.ts ${command} <name>`);
  const host = editableHostPlugins(env);
  const listed = host.names.includes(name);
  if (command === "host-add") {
    if (listed) return `'${name}' is already in ${host.path}; nothing changed`;
    if (!PLUGIN_NAME.test(name)) throw new Error(`'${name}' is not a plugin name (lowercase kebab-case); ${host.path} is unchanged`);
    const installed = availablePlugins(pluginsDir(env));
    if (!installed.includes(name)) {
      throw new Error(
        `plugin '${name}' is not installed in ${pluginsDir(env)} (installed: ${installed.join(", ") || "none"}); ${host.path} is unchanged`,
      );
    }
  } else if (!listed) {
    return `'${name}' is not in ${host.path}; nothing changed`;
  }
  setHostPlugin(name, command === "host-add", env);
  return command === "host-add"
    ? `added '${name}' to ${host.path}: it is offered the alerts of every project on this host, and no other hook`
    : `removed '${name}' from ${host.path}`;
}

function main(): void {
  const argv = process.argv.slice(2);
  const command = argv[0];
  if (command === "host-add" || command === "host-remove") {
    try {
      console.log(editHostPlugins(command, argv.slice(1), process.env));
    } catch (error) {
      console.error(`${command}: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
    return;
  }
  const root = process.env.RALPH_STATE_ROOT ?? projectRoot();
  if (command === "event") {
    const event = eventFromFlags(argv.slice(1), process.env, loopName(root, process.env));
    if (event !== null) offerEvents(root, [event]);
  } else if (command === "pulse") {
    runPulse(root, argv.slice(1));
  } else if (command === "enabled") {
    const enabled = enabledPlugins(root);
    console.log(enabled.names.join(" "));
    // On stderr: scripts read stdout as the list itself.
    for (const line of originLines(enabled, process.env)) console.error(line);
  } else if (command === "status" || command === undefined) {
    runStatus(root, argv.slice(1));
  }
}

if (import.meta.main) {
  try {
    main();
  } catch {
    // Never fatal and never noisy: the host is called with its output
    // discarded, and a host that could fail a loop would defeat its purpose.
  }
}
