#!/usr/bin/env bun
/**
 * Remember, per host, that a runner account hit its usage limit (#78).
 *
 * A delegated runner (codex, opencode, ...) that hits its account's usage
 * limit fails every turn until the limit resets. Without a memory of that,
 * each delegation spends a whole round rediscovering it. This module keeps a
 * one-hour mark per runner account so the caller (`delegate.sh`) can skip a
 * runner it already knows is spent.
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
 *       a runner usage-limit signal in the file: write the mark for an hour
 *       and print its `until`. Always exits 0 — this bookkeeping must never
 *       change the caller's exit code (house rule 1).
 *   Bad usage exits 3.
 *
 * Two writers racing may lose one mark; that only costs one wasted round, so
 * there is no locking.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const MARK_MINUTES = 60;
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

/**
 * The evidence of the first runner-sourced usage-limit signal, or null. A
 * missing `source` counts as runner, as in `readLiveSignals`
 * (`runner-failure.ts`); a tool's own usage-limit text is not the runner's
 * account being spent.
 */
export function findRunnerUsageLimit(lines: string[]): string | null {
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
    return typeof parsed.evidence === "string" ? parsed.evidence : "";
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
 * Mark the runner account limited for an hour if the signals file holds a
 * runner usage-limit signal. Returns the `until` written, or null. Throws on
 * an unreadable signals file or a failed write; the CLI catches.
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
  const evidence = findRunnerUsageLimit(readFileSync(signalsPath, "utf8").split("\n"));
  if (evidence === null) return null;
  const until = new Date(now.getTime() + MARK_MINUTES * 60_000).toISOString();
  writeLimit(file, { runner, account, until, evidence: evidence.slice(0, EVIDENCE_MAX) }, now);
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
