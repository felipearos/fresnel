#!/usr/bin/env bun
/**
 * A project's sleep: one switch that softly pauses every loop of a project.
 *
 * An operator going to bed, or handing the machine to something else for a
 * while, wants every agent of a project to stand down without killing any of
 * them and without visiting each loop to pause it. Pausing loop by loop has
 * two holes besides the clicks: a loop started after the round of pauses is
 * not paused, and one the dashboard's reconciler restarts is a new run that
 * a pause addressed to the old one may not reach.
 *
 * So the sleep is not a command to any loop. It is one marker in git's common
 * directory, `ralph-sleep.json` beside the claim and host leases, which every
 * worktree of the repository shares — and every loop of a project is a
 * worktree of its repository. Each loop reads it at the checkpoint before its
 * next iteration (`controls.ts poll`), and holds there while it stands:
 *
 *   - SOFT. Only a poll between iterations, or at one of the supervisor's
 *     idle waits, holds for it; a poll at a phase boundary inside an
 *     iteration ignores it. Whatever a loop is in the middle of — a PR it is
 *     shipping, a ticket half done — it finishes first.
 *   - DERIVED, never recorded in a loop's own control record. Waking the
 *     project is removing the marker, and every loop goes on at its next poll
 *     with nothing left behind to clear by hand. An operator's own pause of
 *     one loop is a different instruction and outlives a wake.
 *   - FAIL-OPEN. A marker nobody can read is no marker: a loop must never be
 *     held overnight by a file it cannot make sense of (see CLAUDE.md).
 *   - TIMED, optionally (#133). A marker with `until` (an ISO 8601 UTC
 *     instant) reads as awake from that instant on, so the project wakes by
 *     itself at each loop's next poll after it, with nobody running anything.
 *
 * Usage, from any checkout of the project (or with RALPH_STATE_ROOT set):
 *   ralph/project-sleep.ts status [--json]
 *   ralph/project-sleep.ts sleep  [--why <text>] [--by <who>] [--until <time>|--for <duration>] [--json]
 *   ralph/project-sleep.ts wake   [--json]
 *
 * `--until` takes `2026-12-07T08:00-03:00` as is, and reads a bare
 * `2026-12-07T08:00` in the global Time zone setting (else the host's zone);
 * `--for` takes `90m`, `4h`, `2d`. A wake time not in the future, or both
 * flags at once, exit 64 with nothing written.
 *
 * `--json` prints the view the dashboard reads:
 *   {"version":1,"asleep":true,"since":"<iso>","why":"…","by":"dashboard","until":"<iso>"|null}
 */
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { commonStatePath } from "../claims/claim-lease";
import { readHostSettings } from "../dashboard/host-settings";
import { cliWakeStamp, parseDuration, parseWakeTime, wakeIn } from "../dashboard/ui/wake-time";

/** The marker's name in git's common directory. */
export const SLEEP_FILE_NAME = "ralph-sleep.json";

export interface ProjectSleep {
  since: string;
  why: string | null;
  by: string | null;
  /** When it wakes by itself, as an ISO 8601 UTC instant; null sleeps until woken. */
  until: string | null;
}

export interface SleepView {
  version: 1;
  asleep: boolean;
  since: string | null;
  why: string | null;
  by: string | null;
  until: string | null;
}

/** Where the marker for the project `root` belongs to lives. */
export function sleepPathFor(root: string): string {
  return commonStatePath(SLEEP_FILE_NAME, root);
}

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;

/**
 * The marker, or null when there is none — or none anybody can read. A torn
 * write, a hand edit gone wrong, a version from the future: each reads as
 * awake, because the alternative is a loop held by a file it cannot parse.
 * So does a marker whose `until` is at or before `now` (the sleep is over),
 * and one whose `until` is there but is not a time: FAIL-OPEN, not an
 * open-ended sleep, since its writer meant it to end and nobody can say when.
 */
export function parseSleep(raw: string, now: Date = new Date()): ProjectSleep | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.version !== 1) return null;
  const since = text(record.since);
  if (since === null || Number.isNaN(Date.parse(since))) return null;
  let until: string | null = null;
  if (record.until !== undefined && record.until !== null) {
    if (typeof record.until !== "string") return null;
    const at = Date.parse(record.until);
    if (Number.isNaN(at) || at <= now.getTime()) return null;
    until = record.until;
  }
  return { since, why: text(record.why), by: text(record.by), until };
}

export function readSleep(path: string, now?: Date): ProjectSleep | null {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  return parseSleep(raw, now);
}

/** Is the project `root` belongs to asleep? Never throws. */
export function projectSleep(root: string, now?: Date): ProjectSleep | null {
  try {
    return readSleep(sleepPathFor(root), now);
  } catch {
    return null;
  }
}

/**
 * Put the project to sleep. Already asleep, the marker is left as it is: the
 * time it fell asleep, and why, are what an operator reads in the morning, and
 * a second click must not rewrite them — nor its wake time: changing that is
 * a wake and a new sleep. A marker whose `until` has passed reads as awake,
 * so a sleep over it writes a new one.
 */
export function sleep(
  path: string,
  options: { why?: string | null; by?: string | null; until?: Date | null; now?: Date } = {},
): ProjectSleep {
  const now = options.now ?? new Date();
  const current = readSleep(path, now);
  if (current !== null) return current;
  const marker: ProjectSleep = {
    since: now.toISOString(),
    why: text(options.why),
    by: text(options.by),
    until: options.until ? options.until.toISOString() : null,
  };
  mkdirSync(dirname(path), { recursive: true });
  // A temp file and a rename, so a loop polling mid-write never reads half a
  // marker — which would read as awake, and let it take one more ticket.
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ version: 1, ...marker }, null, 2)}\n`);
  renameSync(temp, path);
  return marker;
}

/** Wake the project. Waking one that is awake is not an error. */
export function wake(path: string): void {
  try {
    unlinkSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export function viewOf(marker: ProjectSleep | null): SleepView {
  return marker === null
    ? { version: 1, asleep: false, since: null, why: null, by: null, until: null }
    : { version: 1, asleep: true, ...marker };
}

/** Whether this runtime's Intl knows `zone`. */
function knownZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/**
 * The zone a wake time is read and shown in: the global Time zone setting,
 * else the host's (`TZ` when Intl knows it, else the runtime's), else UTC.
 * Never throws — a settings file nobody can read is Automatic.
 */
export function wakeZone(env: NodeJS.ProcessEnv = process.env): string {
  try {
    const setting = readHostSettings(env).timeZone;
    if (setting !== null) return setting;
  } catch {
    // Fall through to the host's zone.
  }
  const tz = env.TZ;
  if (tz !== undefined && tz !== "" && knownZone(tz)) return tz;
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (resolved) return resolved;
  } catch {
    // Fall through to UTC.
  }
  return "UTC";
}

/** The line a loop's pane and record show while it holds for the sleep. */
export function sleepReason(marker: ProjectSleep, zone?: string): string {
  const who = marker.by === null ? "" : ` by ${marker.by}`;
  const wakes = marker.until === null ? "" : ` — wakes ${cliWakeStamp(new Date(marker.until), zone ?? wakeZone())}`;
  return `the project is asleep since ${marker.since}${who}${marker.why === null ? "" : ` — ${marker.why}`}${wakes}; wake it to go on`;
}

function flag(argv: string[], name: string): string | null {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? null : (argv[at + 1] ?? null);
}

const USAGE =
  "usage: project-sleep.ts status|sleep|wake [--why <text>] [--by <who>] [--until <time>|--for <duration>] [--json]";

/** The wake time `--until` / `--for` ask for: an instant, none, or the line to refuse them with. */
function wakeFlag(argv: string[], now: Date, zone: string): { until: Date | null } | { error: string } {
  const hasUntil = argv.includes("--until");
  const hasFor = argv.includes("--for");
  if (hasUntil && hasFor) return { error: "--until and --for are one wake time: give one of them" };
  if (hasUntil) {
    const value = flag(argv, "until");
    if (value === null || value.startsWith("--")) return { error: "--until needs a time, like 2026-12-07T08:00" };
    const parsed = parseWakeTime(value, zone, now);
    return parsed.ok ? { until: parsed.until } : { error: `--until: ${parsed.error}` };
  }
  if (hasFor) {
    const value = flag(argv, "for");
    if (value === null || value.startsWith("--")) return { error: "--for needs a duration, like 90m, 4h or 2d" };
    const ms = parseDuration(value);
    if (ms === null) return { error: `--for: "${value}" is not a duration like 90m, 4h or 2d` };
    return { until: wakeIn(ms, now) };
  }
  return { until: null };
}

export function main(argv: string[], options: { now?: Date; env?: NodeJS.ProcessEnv } = {}): number {
  const env = options.env ?? process.env;
  const now = options.now ?? new Date();
  const root = env.RALPH_STATE_ROOT ?? process.cwd();
  const path = sleepPathFor(root);
  const zone = wakeZone(env);
  const [command = "status", ...rest] = argv;
  if (command === "sleep") {
    const wakeAt = wakeFlag(rest, now, zone);
    if ("error" in wakeAt) {
      console.error(`project-sleep: ${wakeAt.error}`);
      return 64;
    }
    sleep(path, { why: flag(rest, "why"), by: flag(rest, "by"), until: wakeAt.until, now });
  } else if (command === "wake") wake(path);
  else if (command !== "status") {
    console.error(USAGE);
    return 64;
  }
  const view = viewOf(readSleep(path, now));
  if (rest.includes("--json")) {
    console.log(JSON.stringify(view));
  } else if (view.asleep) {
    console.log(`asleep — ${sleepReason(view as ProjectSleep, zone)}`);
  } else {
    // A marker that reads as asleep at the dawn of time is one whose wake time has passed.
    const ended = existsSync(path) ? readSleep(path, new Date(-8.64e15)) : null;
    if (ended?.until) console.log(`awake (the sleep ended at ${cliWakeStamp(new Date(ended.until), zone)})`);
    else console.log(existsSync(path) ? "awake (the sleep marker is unreadable, so it is ignored)" : "awake");
  }
  return 0;
}

if (import.meta.main) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`project-sleep: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
