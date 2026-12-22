#!/usr/bin/env bun
/**
 * Remember, per host, that a runner account hit its usage limit (#78).
 *
 * A delegated runner (codex, opencode, ...) that hits its account's usage
 * limit fails every turn until the limit resets. Without a memory of that,
 * each delegation spends a whole round rediscovering it. This module keeps a
 * mark per runner account so the caller (`delegate.sh`) can skip a runner it
 * already knows is spent.
 *
 * The mark lasts until the reset time the runner names, plus a small margin
 * (#631): a weekly limit marked for an hour costs a wasted round every hour
 * until it resets. A refusal that names no time this module can read is marked
 * for an hour. To retry a runner early (say, after buying more usage), delete
 * the marks file.
 *
 * Store: one JSON file, RALPH_RUNNER_LIMIT_FILE, default
 * `${XDG_STATE_HOME:-$HOME/.local/state}/ralph/runner-limits.json`:
 *
 *   { "<runner>[:<account>]": { runner, account, until, evidence } }
 *
 * Usage:
 *   runner-limit.ts check --runner <r> [--account <path>]
 *       a live mark: print its `until`, exit 0. Anything else (no file, no
 *       entry, past or unparseable `until`, any error): print nothing, exit 1.
 *   runner-limit.ts mark --runner <r> [--account <path>] --signals <jsonl>
 *       a runner usage-limit signal in the file: write the mark (until the
 *       reset it names, else for an hour) and print its `until`. Always exits
 *       0 — this bookkeeping must never change the caller's exit code (house
 *       rule 1).
 *   Bad usage exits 3.
 *
 * Two writers racing may lose one mark; that only costs one wasted round, so
 * there is no locking.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** How long a mark lasts when the runner names no reset time we can read. */
export const MARK_MINUTES = 60;
/** Past the named reset: the runner drops the seconds, and clocks differ. */
export const RESET_MARGIN_MINUTES = 2;
/**
 * A bare clock time this recently past when the runner said it is the reset
 * that just happened, not tomorrow's: a clock a little fast, or a refusal
 * printed as the minute turned, must not cost the account a day.
 */
export const JUST_PASSED_MINUTES = 10;
/** The longest mark: a misread date must not shut an account out for a year. */
export const MARK_MAX_DAYS = 31;
export const EVIDENCE_MAX = 300;

export type RunnerLimitEntry = {
  runner: string;
  account: string;
  until: string;
  evidence: string;
};

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function defaultLimitFile(env: NodeJS.ProcessEnv = process.env): string {
  if (env.RALPH_RUNNER_LIMIT_FILE) return env.RALPH_RUNNER_LIMIT_FILE;
  const state = env.XDG_STATE_HOME || join(env.HOME || homedir(), ".local", "state");
  return join(state, "ralph", "runner-limits.json");
}

export function limitKey(runner: string, account = ""): string {
  return account ? `${runner}:${account}` : runner;
}

function readStore(file: string): Json {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    return isObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function liveUntil(entry: unknown, now: Date): string | null {
  if (!isObject(entry) || typeof entry.until !== "string") return null;
  const untilMs = Date.parse(entry.until);
  if (!Number.isFinite(untilMs) || untilMs <= now.getTime()) return null;
  return entry.until;
}

/** The live mark's `until` for this runner account, or null. Never throws. */
export function checkLimit(file: string, runner: string, account: string, now: Date): string | null {
  try {
    return liveUntil(readStore(file)[limitKey(runner, account)], now);
  } catch {
    return null;
  }
}

const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

/**
 * The two forms Codex prints, "Dec 22nd, 2026 11:32 PM" and "11:32 PM". The
 * time must follow "try again at" directly and end the sentence, so a form we
 * do not know (no year, a timezone, "tomorrow") is unread instead of half read.
 */
const RESET_PATTERN =
  /\btry\s+again\s+at\s+(?:([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th),\s*(\d{4})\s+)?(\d{1,2}):(\d{2})\s*([ap])m(?:\.?\s*$|\.\s)/i;

/**
 * "You've hit your usage limit for <model>. Switch to another model now, or try
 * again at ...": only that model is spent. The mark is per account, so holding
 * it until the reset would shut out the models that still work.
 */
const ONE_MODEL_PATTERN = /\busage\s+limit\s+for\s/i;

/** The start of the clock minute, the precision the runner prints. */
function minuteOf(date: Date): number {
  return Math.floor(date.getTime() / 60_000) * 60_000;
}

/** The next instant, from the minute of `from` on, when the local clock reads the time. */
function nextClockTime(hour: number, minute: number, from: Date): Date {
  const [year, month, day] = [from.getFullYear(), from.getMonth(), from.getDate()];
  const first = new Date(year, month, day, hour, minute);
  if (first.getTime() >= minuteOf(from)) return first;
  // The night the clocks go back an hour is read twice, and `Date` gives the
  // first reading: without this, a reset in the second one would be a day late.
  const second = new Date(first.getTime() + 60 * 60_000);
  if (second.getHours() === hour && second.getMinutes() === minute && second.getTime() >= minuteOf(from)) return second;
  // Calendar day + 1, not +24 h, which is an hour off when the clocks change.
  return new Date(year, month, day + 1, hour, minute);
}

/**
 * The reset time a usage-limit refusal names, or null when it names none we can
 * read, one that is already past, or one of a single model. `saidAt` is the signal's ISO timestamp: a
 * time with no date counts from there, because a killed run can be marked many
 * minutes after the refusal, and a time that passed meanwhile is not tomorrow's.
 * Times are read in the host's timezone, the one the runner prints them in.
 */
export function readResetTime(evidence: string, saidAt: string | undefined, now: Date): Date | null {
  if (ONE_MODEL_PATTERN.test(evidence)) return null;
  const match = RESET_PATTERN.exec(evidence);
  if (!match) return null;
  const [, monthName, dayText, yearText, hourText, minuteText, half] = match;
  const hour12 = Number(hourText);
  const minute = Number(minuteText);
  if (hour12 < 1 || hour12 > 12 || minute > 59) return null;
  const hour = (hour12 % 12) + (half?.toLowerCase() === "p" ? 12 : 0);

  let reset: Date;
  if (monthName) {
    const name = monthName.toLowerCase();
    const month = MONTHS.findIndex((full) => name === full || name === full.slice(0, 3));
    if (month < 0) return null;
    const day = Number(dayText);
    reset = new Date(Number(yearText), month, day, hour, minute);
    // `Date` rolls Feb 30th over to March; such a date is a misread, not a reset.
    if (reset.getMonth() !== month || reset.getDate() !== day) return null;
  } else {
    const saidMs = Date.parse(saidAt ?? "");
    const said = saidMs <= now.getTime() ? saidMs : now.getTime();
    reset = nextClockTime(hour, minute, new Date(said - JUST_PASSED_MINUTES * 60_000));
  }
  return reset.getTime() >= minuteOf(now) ? reset : null;
}

/**
 * The first runner-sourced usage-limit signal (its evidence, and when the
 * runner said it if the signal tells), or null. A missing `source` counts as
 * runner, as in `readLiveSignals` (`runner-failure.ts`); a tool's own
 * usage-limit text is not the runner's account being spent.
 */
export function findRunnerUsageLimit(lines: string[]): { evidence: string; at?: string } | null {
  for (const line of lines) {
    if (!line.trim()) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isObject(parsed)) continue;
    if (parsed.kind !== "usage-limit" || parsed.source === "tool") continue;
    return {
      evidence: typeof parsed.evidence === "string" ? parsed.evidence : "",
      at: typeof parsed.at === "string" ? parsed.at : undefined,
    };
  }
  return null;
}

/** Write the mark, keeping other live entries and dropping dead ones. */
export function writeLimit(file: string, entry: RunnerLimitEntry, now: Date): void {
  const kept: Json = {};
  for (const [key, value] of Object.entries(readStore(file))) {
    if (liveUntil(value, now)) kept[key] = value;
  }
  kept[limitKey(entry.runner, entry.account)] = entry;
  mkdirSync(dirname(file), { recursive: true });
  // tmp+rename so a racing `check` never reads half a file.
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(kept, null, 2)}\n`);
  renameSync(tmp, file);
}

/**
 * Mark the runner account limited if the signals file holds a runner
 * usage-limit signal: until the reset time its evidence names plus the margin,
 * `MARK_MAX_DAYS` at most, or for `MARK_MINUTES` when it names none we can
 * read. Deleting the marks file is how to retry early. Returns the `until`
 * written, or null. Throws on an unreadable signals file or a failed write; the
 * CLI catches.
 */
export function markLimit(
  file: string,
  runner: string,
  account: string,
  signalsPath: string,
  now: Date,
): string | null {
  // No signals file is the usual case: the renderer creates it only when the
  // run raised a signal, so its absence means "no limit", not an error.
  if (!existsSync(signalsPath)) return null;
  const signal = findRunnerUsageLimit(readFileSync(signalsPath, "utf8").split("\n"));
  if (signal === null) return null;
  // The evidence as signalled, not the slice stored below, which could cut the
  // time off. The renderer has its own cap (`evidenceMaxChars`); a time lost to
  // that one falls back to the hour.
  const reset = readResetTime(signal.evidence, signal.at, now);
  const untilMs = reset
    ? Math.min(reset.getTime() + RESET_MARGIN_MINUTES * 60_000, now.getTime() + MARK_MAX_DAYS * 24 * 60 * 60_000)
    : now.getTime() + MARK_MINUTES * 60_000;
  const until = new Date(untilMs).toISOString();
  writeLimit(file, { runner, account, until, evidence: signal.evidence.slice(0, EVIDENCE_MAX) }, now);
  return until;
}

function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

const USAGE =
  "usage: runner-limit.ts check --runner <r> [--account <path>]\n" +
  "       runner-limit.ts mark --runner <r> [--account <path>] --signals <jsonl>";

export function main(args: string[], now = new Date(), file = defaultLimitFile()): number {
  const command = args[0];
  const rest = args.slice(1);
  const runner = flag(rest, "--runner");
  if ((command !== "check" && command !== "mark") || !runner) {
    console.error(USAGE);
    return 3;
  }
  const account = flag(rest, "--account") ?? "";
  if (command === "check") {
    const until = checkLimit(file, runner, account, now);
    if (!until) return 1;
    console.log(until);
    return 0;
  }
  const signalsPath = flag(rest, "--signals");
  if (!signalsPath) {
    console.error(USAGE);
    return 3;
  }
  try {
    const until = markLimit(file, runner, account, signalsPath, now);
    if (until) console.log(until);
  } catch (error) {
    // Bookkeeping only: report once and leave the caller's exit code alone.
    console.error(`runner-limit: mark skipped: ${error instanceof Error ? error.message : String(error)}`);
  }
  return 0;
}

if (import.meta.main) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch {
    process.exitCode = process.argv[2] === "mark" ? 0 : 1;
  }
}
