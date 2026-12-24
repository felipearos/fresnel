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

import { projectStatePath } from "../claims/claim-lease";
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
  return projectStatePath(SLEEP_FILE_NAME, root);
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
 *
 * `openEnded` is the one exception: a caller whose sleep must last until a
 * wake (a scheduled "sleep" automation) drops a standing wake time, keeping
 * the rest. Without it, an operator's "in 4 h" from the dialog would silently
 * end the automation's overnight sleep at its old time.
 */
export function sleep(
  path: string,
  options: { why?: string | null; by?: string | null; until?: Date | null; now?: Date; openEnded?: boolean } = {},
): ProjectSleep {
  const now = options.now ?? new Date();
  const current = readSleep(path, now);
  if (current !== null && (current.until === null || options.openEnded !== true)) return current;
  const marker: ProjectSleep =
    current !== null
      ? { ...current, until: null }
      : {
          since: now.toISOString(),
          why: text(options.why),
          by: text(options.by),
          until: options.until ? options.until.toISOString() : null,
        };
  writeMarker(path, marker);
  return marker;
}

function writeMarker(path: string, marker: ProjectSleep): void {
  mkdirSync(dirname(path), { recursive: true });
  // A temp file and a rename, so a loop polling mid-write never reads half a
  // marker — which would read as awake, and let it take one more ticket.
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ version: 1, ...marker }, null, 2)}\n`);
  renameSync(temp, path);
}

/**
 * Remove a marker whose wake time has passed, best effort. Nothing depends on
 * it — the marker already reads as awake — but `ralph.sh`'s cheap existence
 * test (`control_pending`) runs this CLI on every poll slice while a marker
 * file is there, so an ended one left behind would spawn a bun every slice of
 * every loop until someone next slept or woke the project. The marker is
 * moved aside first and judged there, so a sleep written in between is put
 * back rather than deleted. Never throws.
 */
export function clearEnded(path: string, now: Date = new Date()): void {
  try {
    const ended = readSleep(path, new Date(-8.64e15));
    if (ended === null || ended.until === null || Date.parse(ended.until) > now.getTime()) return;
    const aside = `${path}.${process.pid}.ended`;
    renameSync(path, aside);
    const moved = readSleep(aside, new Date(-8.64e15));
    if (moved !== null && moved.until !== null && Date.parse(moved.until) <= now.getTime()) unlinkSync(aside);
    else renameSync(aside, path);
  } catch {
    // Best effort: an ended marker that stays only costs the poll a bun run.
  }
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

/** The flags that take a value; the one that takes none is `--json`. */
const VALUE_FLAGS = new Set(["--why", "--by", "--until", "--for"]);

/**
 * The flags as given, read left to right: a value is never read as a flag,
 * so a reason that happens to be "--for" stays a reason. A flag with no
 * value after it reads as null.
 */
function parseFlags(argv: string[]): { values: Map<string, string | null>; json: boolean } {
  const values = new Map<string, string | null>();
  let json = false;
  for (let at = 0; at < argv.length; at += 1) {
    const token = argv[at]!;
    if (token === "--json") json = true;
    else if (VALUE_FLAGS.has(token)) {
      // The next token is the value whatever it looks like: the page passes a
      // reason as typed, and "--why --for" means the reason "--for".
      values.set(token.slice(2), argv[at + 1] ?? null);
      at += 1;
    }
  }
  return { values, json };
}

const USAGE =
  "usage: project-sleep.ts status|sleep|wake [--why <text>] [--by <who>] [--until <time>|--for <duration>] [--json]";

/** The wake time `--until` / `--for` ask for: an instant, none, or the line to refuse them with. */
function wakeFlag(flags: Map<string, string | null>, now: Date, zone: string): { until: Date | null } | { error: string } {
  const hasUntil = flags.has("until");
  const hasFor = flags.has("for");
  if (hasUntil && hasFor) return { error: "--until and --for are one wake time: give one of them" };
  if (hasUntil) {
    const value = flags.get("until") ?? null;
    if (value === null) return { error: "--until needs a time, like 2026-12-07T08:00" };
    const parsed = parseWakeTime(value, zone, now);
    return parsed.ok ? { until: parsed.until } : { error: `--until: ${parsed.error}` };
  }
  if (hasFor) {
    const value = flags.get("for") ?? null;
    if (value === null) return { error: "--for needs a duration, like 90m, 4h or 2d" };
    const ms = parseDuration(value);
    if (ms === null) return { error: `--for: "${value}" is not a duration like 90m, 4h or 2d` };
    const until = wakeIn(ms, now);
    // A duration past the end of Date's range is an Invalid Date, which would throw when written.
    if (Number.isNaN(until.getTime())) return { error: `--for: "${value}" is too long` };
    return { until };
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
  const flags = parseFlags(rest);
  if (command === "sleep") {
    const wakeAt = wakeFlag(flags.values, now, zone);
    if ("error" in wakeAt) {
      console.error(`project-sleep: ${wakeAt.error}`);
      return 64;
    }
    const kept = sleep(path, { why: flags.values.get("why") ?? null, by: flags.values.get("by") ?? null, until: wakeAt.until, now });
    // Already asleep with another wake time: say so, since the asked-for one was not taken.
    if (kept.until !== (wakeAt.until?.toISOString() ?? null)) {
      const wakes = kept.until === null ? "until woken" : `until ${cliWakeStamp(new Date(kept.until), zone)}`;
      console.error(`project-sleep: already asleep ${wakes}; wake it and sleep again to change that`);
    }
  } else if (command === "wake") wake(path);
  else if (command !== "status") {
    console.error(USAGE);
    return 64;
  }
  const view = viewOf(readSleep(path, now));
  if (flags.json) {
    console.log(JSON.stringify(view));
  } else if (view.asleep) {
    console.log(`asleep — ${sleepReason(view as ProjectSleep, zone)}`);
  } else {
    // A marker that reads as asleep at the dawn of time is one whose wake time has passed.
    const ended = existsSync(path) ? readSleep(path, new Date(-8.64e15)) : null;
    if (ended?.until) console.log(`awake (the sleep ended at ${cliWakeStamp(new Date(ended.until), zone)})`);
    else console.log(existsSync(path) ? "awake (the sleep marker is unreadable, so it is ignored)" : "awake");
  }
  // After the answer, so the line above can still say when the sleep ended.
  if (!view.asleep) clearEnded(path, now);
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
