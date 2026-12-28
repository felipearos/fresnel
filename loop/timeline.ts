#!/usr/bin/env bun
import { closeSync, fstatSync, openSync, readFileSync, readSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { STAGES, type Stage } from "../models/models";
import { projectRoot } from "./paths";

export interface TimelineEvent extends Record<string, unknown> {
  ralph_stage?: unknown;
  ralph_iteration?: unknown;
  ralph_run?: unknown;
  ralph_received_at?: unknown;
}

export interface TimelineActivity {
  stage: Stage;
  label: string;
  at: string;
  iteration: number | null;
  run: string | null;
}

export const STAGE_STATES = ["started", "completed", "failed", "degraded"] as const;
export type TimelineStageState = (typeof STAGE_STATES)[number];

export interface TimelineStageEvent {
  stage: Stage;
  state: TimelineStageState;
  invocation: string;
  runner: string;
  model: string;
  at: string;
  iteration: number | null;
  run: string | null;
}

export interface TimelineRead {
  exists: boolean;
  path: string | null;
  events: TimelineEvent[];
  activities: TimelineActivity[];
}

const compact = (value: unknown, maximum = 240): string => {
  const text =
    typeof value === "string"
      ? value.replace(/\s+/g, " ").trim()
      : value === null || value === undefined
        ? ""
        : JSON.stringify(value);
  return text.length <= maximum ? text : `${text.slice(0, maximum - 1)}…`;
};

const summarizeToolInput = (input: unknown): string => {
  if (!input || typeof input !== "object" || Array.isArray(input))
    return compact(input);
  const fields = input as Record<string, unknown>;
  for (const key of [
    "command",
    "filePath",
    "file_path",
    "path",
    "pattern",
    "query",
    "description",
  ]) {
    if (typeof fields[key] === "string" && fields[key].trim())
      return compact(fields[key]);
  }
  return compact(input);
};

const activity = (
  event: TimelineEvent,
  label: string,
): TimelineActivity | null => {
  if (
    typeof event.ralph_stage !== "string" ||
    !(STAGES as readonly string[]).includes(event.ralph_stage) ||
    typeof event.ralph_received_at !== "string" ||
    !label
  ) {
    return null;
  }
  return {
    stage: event.ralph_stage as Stage,
    label,
    at: event.ralph_received_at,
    iteration:
      typeof event.ralph_iteration === "number" ? event.ralph_iteration : null,
    run: typeof event.ralph_run === "string" ? event.ralph_run : null,
  };
};

export function activitiesFor(event: TimelineEvent): TimelineActivity[] {
  const found: TimelineActivity[] = [];
  const push = (label: string): void => {
    const value = activity(event, label);
    if (value) found.push(value);
  };
  const type = event.type;

  if (type === "ralph_stage") {
    const state = typeof event.state === "string" ? event.state : "unknown";
    const runner = typeof event.runner === "string" ? event.runner : "unknown";
    push(`stage ${state} · ${runner}`);
    return found;
  }

  if (type === "assistant") {
    const message =
      event.message && typeof event.message === "object" ? event.message : {};
    const content = (message as { content?: unknown }).content;
    for (const block of Array.isArray(content) ? content : []) {
      if (!block || typeof block !== "object") continue;
      const item = block as Record<string, unknown>;
      if (item.type === "tool_use") {
        const name = typeof item.name === "string" ? item.name : "unknown";
        push(
          `tool ${name} — ${summarizeToolInput(item.input)}`.replace(/ — $/, ""),
        );
      } else if (item.type === "thinking")
        push(`thinking — ${compact(item.thinking)}`);
      else if (item.type === "text") push(`text — ${compact(item.text)}`);
    }
    return found;
  }

  if (type === "user") {
    const message =
      event.message && typeof event.message === "object" ? event.message : {};
    const content = (message as { content?: unknown }).content;
    for (const block of Array.isArray(content) ? content : []) {
      if (!block || typeof block !== "object") continue;
      const item = block as Record<string, unknown>;
      if (item.type === "tool_result") {
        push(
          `tool result ${item.is_error ? "error" : "ok"} — ${compact(item.content)}`,
        );
      }
    }
    return found;
  }

  if (type === "tool_use") {
    const part =
      event.part && typeof event.part === "object"
        ? (event.part as Record<string, unknown>)
        : {};
    const state =
      part.state && typeof part.state === "object"
        ? (part.state as Record<string, unknown>)
        : {};
    const tool = typeof part.tool === "string" ? part.tool : "tool";
    if (state.status === "error") {
      push(
        `tool ${tool} error — ${compact(state.error ?? state.output ?? state.message)}`,
      );
    } else {
      push(
        `tool ${tool} — ${summarizeToolInput(state.input)}`.replace(/ — $/, ""),
      );
    }
    return found;
  }

  if (type === "text") {
    const part =
      event.part && typeof event.part === "object"
        ? (event.part as Record<string, unknown>)
        : {};
    push(`text — ${compact(part.text)}`);
    return found;
  }

  if (type === "item.started" || type === "item.completed") {
    const item =
      event.item && typeof event.item === "object"
        ? (event.item as Record<string, unknown>)
        : {};
    if (item.type === "command_execution")
      push(`tool bash — ${compact(item.command)}`);
    else if (item.type === "agent_message")
      push(`text — ${compact(item.text)}`);
    else if (typeof item.type === "string") push(`tool ${item.type}`);
    return found;
  }

  if (type === "rate_limit_event") {
    // Claude reports its quota on most turns ("allowed", "allowed_warning"); only
    // a rejection that overage is not absorbing actually stalls the runner.
    const info =
      event.rate_limit_info && typeof event.rate_limit_info === "object"
        ? (event.rate_limit_info as Record<string, unknown>)
        : {};
    const status = typeof info.status === "string" ? info.status : "unknown";
    const absorbed = info.isUsingOverage === true || info.overageInUse === true;
    push(`rate limit ${status === "rejected" && absorbed ? "overage" : status}`);
  } else if (type === "system") push(`system — ${compact(event.subtype)}`);
  else if (type === "invalid") push("invalid event");
  return found;
}

export function stageEventFor(event: TimelineEvent): TimelineStageEvent | null {
  if (
    event.type !== "ralph_stage" ||
    typeof event.ralph_stage !== "string" ||
    !(STAGES as readonly string[]).includes(event.ralph_stage) ||
    typeof event.state !== "string" ||
    !(STAGE_STATES as readonly string[]).includes(event.state) ||
    typeof event.invocation !== "string" ||
    !event.invocation ||
    typeof event.runner !== "string" ||
    typeof event.model !== "string" ||
    typeof event.ralph_received_at !== "string"
  ) {
    return null;
  }
  return {
    stage: event.ralph_stage as Stage,
    state: event.state as TimelineStageState,
    invocation: event.invocation,
    runner: event.runner,
    model: event.model,
    at: event.ralph_received_at,
    iteration: typeof event.ralph_iteration === "number" ? event.ralph_iteration : null,
    run: typeof event.ralph_run === "string" ? event.ralph_run : null,
  };
}

export function parseTimeline(raw: string): TimelineEvent[] {
  const events: TimelineEvent[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const value: unknown = JSON.parse(line);
      if (value && typeof value === "object" && !Array.isArray(value)) {
        events.push(value as TimelineEvent);
      }
    } catch {
      // A panel remains useful if an old writer left one torn line behind.
    }
  }
  return events;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** `20261225T164921`, the local time `ralph.sh` puts in names, as a number. */
const stampMs = (stamp: string): number => {
  const [year, month, day, hour, minute, second] = [
    stamp.slice(0, 4),
    stamp.slice(4, 6),
    stamp.slice(6, 8),
    stamp.slice(9, 11),
    stamp.slice(11, 13),
    stamp.slice(13, 15),
  ].map(Number) as [number, number, number, number, number, number];
  return new Date(year, month - 1, day, hour, minute, second).getTime();
};

/**
 * Which logs cannot belong to `run`, told without opening them. A loop that
 * was restarted has no log for its run until its first task, and reading every
 * old one to learn that cost an idle loop hundreds of megabytes per status
 * (#1205).
 *
 * `ralph.sh` names a run `<loop>-run-<start>-<pid>` and its logs
 * `iter-<start>-<pid>-<iteration>`. A run id of another shape was set by hand
 * and says nothing about names, so it rules nothing out: null.
 *
 * Another pid alone does not rule a log out: `ralph.sh` keeps a run id it
 * inherits, so a supervisor started from another loop's session writes logs
 * with its own pid under that id. Those are newer than the run.
 *
 * The day of slack is for the clock: both stamps are local time, so at the end
 * of summer time, or after the host changes timezone, an iteration can carry an
 * earlier stamp than its own run. The events of a file that is left are still
 * checked, since a pid can be reused.
 */
function otherRuns(
  run: string | undefined,
): { byName(name: string): boolean; byAge(name: string, modified: number): boolean } | null {
  const own = /-run-(\d{8}T\d{6})-(\d+)$/.exec(run ?? "");
  if (!own) return null;
  const start = stampMs(own[1]!);
  const oldest = start - DAY_MS;
  const parts = (name: string) =>
    /^iter-(\d{8}T\d{6})-(\d+)-\d+\.events\.jsonl$/.exec(name);
  return {
    byName: (name) => {
      const log = parts(name);
      return log !== null && stampMs(log[1]!) < (log[2] === own[2] ? oldest : start);
    },
    // Any other name says nothing, but a log of the run was written after the
    // run started.
    byAge: (name, modified) => parts(name) === null && modified < oldest,
  };
}

export interface TimelineFilter {
  iteration?: number;
  run?: string;
}

/** The logs that can hold what `options` asks for, newest first. */
function candidateLogs(worktree: string, options: TimelineFilter): string[] {
  const logs = join(worktree, ".ralph/logs");
  const others = otherRuns(options.run);
  try {
    return readdirSync(logs)
      .filter((name) => /^iter-.*\.events\.jsonl$/.test(name))
      .filter((name) => !others?.byName(name))
      .map((name) => ({
        name,
        modified: statSync(join(logs, name)).mtimeMs,
        iteration: Number(/-(\d+)\.events\.jsonl$/.exec(name)?.[1] ?? -1),
      }))
      .filter((file) => !others?.byAge(file.name, file.modified))
      .sort(
        (left, right) =>
          right.modified - left.modified || right.iteration - left.iteration,
      )
      .map((file) => join(logs, file.name));
  } catch {
    return [];
  }
}

/** The events of `raw` that `options` asks for, and their activities in receipt order. */
function select(
  raw: string,
  options: TimelineFilter,
): { events: TimelineEvent[]; activities: TimelineActivity[] } {
  const events = parseTimeline(raw).filter(
    (event) =>
      (options.iteration === undefined ||
        event.ralph_iteration === options.iteration) &&
      (options.run === undefined || event.ralph_run === options.run),
  );
  const activities = events
    .flatMap(activitiesFor)
    .sort((left, right) =>
      left.at < right.at ? -1 : left.at > right.at ? 1 : 0,
    );
  return { events, activities };
}

/** One whole log, or null when it cannot be read or holds nothing `options` asks for. */
function readLog(path: string, options: TimelineFilter): ReturnType<typeof select> | null {
  let selected: ReturnType<typeof select>;
  try {
    selected = select(readFileSync(path, "utf8"), options);
  } catch {
    return null;
  }
  const filtered = options.iteration !== undefined || options.run !== undefined;
  return selected.events.length === 0 && filtered ? null : selected;
}

export function readTimeline(
  worktree: string,
  options: TimelineFilter = {},
): TimelineRead {
  for (const path of candidateLogs(worktree, options)) {
    const log = readLog(path, options);
    if (log) return { exists: true, path, ...log };
  }
  return { exists: false, path: null, events: [], activities: [] };
}

const TAIL_BYTES = 64 * 1024;
const SCAN_BYTES = 256 * 1024;
const STAMP_KEY = Buffer.from('"ralph_received_at"');
/** Room for a stamp's key, its `:"`, and a value longer than any `ralph.sh` writes. */
const STAMP_BYTES = STAMP_KEY.length + 2 + 64;

/** Fill `buffer` from `position`. A log cut short since it was measured throws. */
function readFully(fd: number, buffer: Buffer, position: number): void {
  let filled = 0;
  while (filled < buffer.length) {
    const count = readSync(fd, buffer, filled, buffer.length - filled, position + filled);
    if (count === 0) throw new Error("the log is shorter than it was");
    filled += count;
  }
}

/**
 * Whether every event before `end` was received at `at` or earlier, told from
 * the raw bytes: finding the stamps costs a small part of parsing the events.
 *
 * The key with bare quotes cannot come from inside a JSON string, where quotes
 * are escaped. A stamp that is not plainly `:"…"` counts as a later one, so
 * what cannot be read here is parsed.
 */
function noneReceivedAfter(fd: number, end: number, at: string): boolean {
  const buffer = Buffer.allocUnsafe(Math.min(SCAN_BYTES, end));
  // Chunks overlap by one stamp, so that one cut by an edge is whole in the next.
  for (let position = 0; position < end; position += SCAN_BYTES - STAMP_BYTES) {
    const chunk = buffer.subarray(0, Math.min(buffer.length, end - position));
    readFully(fd, chunk, position);
    const last = position + chunk.length === end;
    for (
      let found = chunk.indexOf(STAMP_KEY);
      found !== -1 && (last || found < SCAN_BYTES - STAMP_BYTES);
      found = chunk.indexOf(STAMP_KEY, found + STAMP_KEY.length)
    ) {
      const stamp = /^:"([^"\\]*)"/.exec(
        chunk.toString("utf8", found + STAMP_KEY.length, found + STAMP_BYTES),
      )?.[1];
      if (stamp === undefined || stamp > at) return false;
    }
    if (last) break;
  }
  return true;
}

/**
 * The newest activity of one log out of its last bytes, or null when they do
 * not prove it and the whole log has to be read.
 *
 * The end of a log is not always its newest part: a writer stamps an event
 * before it waits for the append lock, and a clock can be set back. So the
 * bytes before the tail are searched for a later stamp, and the tail grows
 * until it holds an activity that none of them beats.
 */
function newestInTail(path: string, options: TimelineFilter): TimelineActivity | null {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const { size } = fstatSync(fd);
    for (let bytes = TAIL_BYTES; bytes < size; bytes *= 8) {
      const tail = Buffer.allocUnsafe(bytes);
      readFully(fd, tail, size - bytes);
      // Starting after a newline drops the line, and the character, the edge cut.
      const start = tail.indexOf("\n") + 1;
      if (start === 0) continue;
      const newest = select(tail.toString("utf8", start), options).activities.at(-1);
      // On a tie the later line wins, which is the tail's.
      if (newest && noneReceivedAfter(fd, size - bytes + start, newest.at)) return newest;
    }
  } catch {
    // Whatever went wrong, the full read decides, as it did before there was a tail.
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  return null;
}

/** What `readTimeline` has as its last activity, without parsing the whole log for it. */
export const lastTimelineActivity = (
  worktree: string,
  options: TimelineFilter = {},
): { exists: boolean; activity: TimelineActivity | null } => {
  for (const path of candidateLogs(worktree, options)) {
    const newest = newestInTail(path, options);
    if (newest) return { exists: true, activity: newest };
    const log = readLog(path, options);
    if (log) return { exists: true, activity: log.activities.at(-1) ?? null };
  }
  return { exists: false, activity: null };
};

/** Bumped only for a shape change a reader cannot absorb. */
export const TIMELINE_JSON_VERSION = 1;

/**
 * What `timeline.ts --json` prints: a stable, machine-readable contract.
 *
 * The field names are the contract — rename one and every consumer (the
 * operator dashboard's runtime adapter) breaks, so change them only with a
 * `version` bump. `activities` are exactly the ones the text mode renders, in
 * the same receipt order and under the same `--iteration`/`--run` filters,
 * with ANSI escape codes stripped from `label`. A missing or unmatched
 * timeline is `exists: false` with an empty list, not an error: absence is
 * unknown state, not a failed read.
 */
export interface TimelineJson {
  version: typeof TIMELINE_JSON_VERSION;
  exists: boolean;
  /** Absolute path of the selected iteration event file, or null. */
  path: string | null;
  activities: TimelineActivity[];
}

// CSI sequences (colors, cursor moves) plus the bare OSC/two-byte escapes.
const ANSI = /(?:\[[0-?]*[ -/]*[@-~]|\][^]*(?:|\\)|[@-Z\\-_])/g;

export const stripAnsi = (text: string): string => text.replace(ANSI, "");

export function timelineJson(timeline: TimelineRead): TimelineJson {
  return {
    version: TIMELINE_JSON_VERSION,
    exists: timeline.exists,
    path: timeline.path,
    activities: timeline.activities.map((item) => ({
      stage: item.stage,
      label: stripAnsi(item.label),
      at: item.at,
      iteration: item.iteration,
      run: item.run,
    })),
  };
}

const flag = (argv: string[], name: string): string | undefined => {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? undefined : argv[at + 1];
};

function main(): void {
  const argv = process.argv.slice(2);
  const root =
    process.env.RALPH_TIMELINE_ROOT ??
    projectRoot();
  const iterationRaw =
    flag(argv, "iteration") ?? argv.find((arg) => /^\d+$/.test(arg));
  const run = flag(argv, "run");
  const timeline = readTimeline(root, {
    ...(iterationRaw ? { iteration: Number(iterationRaw) } : {}),
    ...(run ? { run } : {}),
  });
  if (argv.includes("--json")) {
    console.log(JSON.stringify(timelineJson(timeline), null, 2));
    return;
  }
  if (!timeline.exists) {
    console.error("timeline: no matching iteration event file");
    process.exitCode = 1;
    return;
  }
  for (const item of timeline.activities) {
    console.log(`[${item.at}] [${item.stage}] ${item.label}`);
  }
}

if (import.meta.main) main();
