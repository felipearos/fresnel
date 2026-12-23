#!/usr/bin/env bun
/**
 * Every run of a loop, with the harness version it ran: one line when a
 * supervisor starts and one when it ends, in `.ralph/logs/runs.jsonl`.
 *
 * `state.json` describes the run in progress and is replaced by the next one,
 * and each run's supervisor log is a file of its own, so neither answers "which
 * version was this loop on when it began to fail?". This does.
 *
 * The lines come from the loop state's own changes (`loggedChange`), called by
 * both of its writers, so a run cannot be recorded there and missing here.
 *
 *   run-log.ts [--loop <name>] [--version <v412>] [--failed] [--limit <n>] [--json]
 *
 * It lists the runs of every worktree of the project it is run in, newest
 * first. `--failed` keeps the runs that failed, stopped blocked or died.
 */
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";

import type { LoopState, StopKind } from "./loop-state";

export const RUN_LOG_RELATIVE_PATH = ".ralph/logs/runs.jsonl";

/** What a run says about the harness it runs. */
export interface RunHarness {
  /** `v412-abc1234`. */
  version: string;
  commit: string;
  /** What the update at its start came to, such as "updated: from v398-1234567". */
  update?: string;
}

export interface RunStart {
  v: 1;
  event: "start";
  run: string;
  loop: string;
  pid: number | null;
  at: string;
  harness: RunHarness | null;
}

export interface RunEnd {
  v: 1;
  event: "end";
  run: string;
  at: string;
  kind: StopKind;
  why: string;
  /** Iterations started. */
  iterations: number;
}

/** What `ralph.sh` exported about the harness; null for a harness that has no version. */
export function harnessFromEnv(env: NodeJS.ProcessEnv): RunHarness | null {
  const version = env.RALPH_HARNESS_VERSION?.trim();
  const commit = env.RALPH_HARNESS_COMMIT?.trim();
  if (!version || !commit) return null;
  const detail = env.RALPH_HARNESS_UPDATE_DETAIL?.trim();
  const update = [env.RALPH_HARNESS_UPDATE?.trim(), detail].filter(Boolean).join(": ");
  return { version, commit, ...(update === "" ? {} : { update }) };
}

/** The lines a change of the loop state adds: a run's first record, and its first ending. */
export function loggedChange(previous: LoopState | null, next: LoopState): (RunStart | RunEnd)[] {
  const prior = previous?.run === next.run ? previous : null;
  const lines: (RunStart | RunEnd)[] = [];
  if (prior === null) {
    lines.push({ v: 1, event: "start", run: next.run, loop: next.owner.loop, pid: next.owner.pid, at: next.heartbeat, harness: next.harness ?? null });
  }
  if (next.stopReason !== null && !prior?.stopReason) {
    const { kind, why, at } = next.stopReason;
    lines.push({ v: 1, event: "end", run: next.run, at, kind, why, iterations: next.iteration?.index ?? 0 });
  }
  return lines;
}

/** Append what changed. Never throws: a log that cannot be written must not cost the record it follows. */
export function logChange(root: string, previous: LoopState | null, next: LoopState): void {
  try {
    const lines = loggedChange(previous, next);
    if (lines.length === 0) return;
    const path = join(root, RUN_LOG_RELATIVE_PATH);
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
  } catch (error) {
    console.error(`run-log: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** One run, its two lines put together. */
export interface Run extends Omit<RunStart, "v" | "event" | "at"> {
  startedAt: string;
  /** Null for a run that wrote no ending: it is still going, or it was killed. */
  end: Pick<RunEnd, "at" | "kind" | "why" | "iterations"> | null;
}

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

/** The runs in a log, oldest first. A line that is not one is skipped, as is an ending with no start. */
export function parseRuns(text: string): Run[] {
  const runs = new Map<string, Run>();
  for (const line of text.split("\n")) {
    let row: unknown;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRow(row) || row.v !== 1 || !isText(row.run) || !isText(row.at)) continue;
    if (row.event === "start" && isText(row.loop)) {
      const said = isRow(row.harness) && isText(row.harness.version) && isText(row.harness.commit) ? row.harness : null;
      runs.set(row.run, {
        run: row.run,
        loop: row.loop,
        pid: typeof row.pid === "number" ? row.pid : null,
        startedAt: row.at,
        harness: said === null ? null : { version: said.version as string, commit: said.commit as string, ...(isText(said.update) ? { update: said.update } : {}) },
        end: null,
      });
    } else if (row.event === "end" && isText(row.kind)) {
      const run = runs.get(row.run);
      // The first ending stands, as it does in the loop state.
      if (run !== undefined && run.end === null) {
        run.end = { at: row.at, kind: row.kind as StopKind, why: isText(row.why) ? row.why : "", iterations: typeof row.iterations === "number" ? row.iterations : 0 };
      }
    }
  }
  return [...runs.values()];
}

/** How a run ended, or that it has not. `alive` is asked only about a run with no ending. */
export type RunOutcome = StopKind | "running" | "died" | "unknown";

export interface ListedRun extends Run {
  worktree: string;
  outcome: RunOutcome;
}

export interface RunFilter {
  loop?: string;
  version?: string;
  failed?: boolean;
  limit?: number;
}

const FAILED: ReadonlySet<RunOutcome> = new Set(["failed", "blocked", "died"]);

/** `v412` names every build of it; a longer word must match from the start too. */
const isVersion = (run: Run, wanted: string): boolean => {
  const version = run.harness?.version;
  return version !== undefined && (version === wanted || version.startsWith(`${wanted}-`) || run.harness!.commit.startsWith(wanted));
};

export function filterRuns(runs: readonly ListedRun[], { loop, version, failed, limit }: RunFilter): ListedRun[] {
  return runs
    .filter((run) => (loop === undefined || run.loop === loop) && (version === undefined || isVersion(run, version)) && (!failed || FAILED.has(run.outcome)))
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
    .slice(0, limit);
}

/** The runs of one worktree. A run with no ending is running only when it is the newest and its supervisor is alive. */
export function runsOf(worktree: string, alive: (pid: number) => "alive" | "dead" | "unknown"): ListedRun[] {
  let text: string;
  try {
    text = readFileSync(join(worktree, RUN_LOG_RELATIVE_PATH), "utf8");
  } catch {
    return [];
  }
  const runs = parseRuns(text);
  return runs.map((run, index) => {
    if (run.end !== null) return { ...run, worktree, outcome: run.end.kind };
    const liveness = index === runs.length - 1 && run.pid !== null ? alive(run.pid) : "dead";
    return { ...run, worktree, outcome: liveness === "alive" ? "running" : liveness === "dead" ? "died" : "unknown" };
  });
}

const minute = (iso: string): string => iso.slice(0, 16).replace("T", " ");

export function describeRun(run: ListedRun): string {
  const ended = run.end === null ? "" : ` · ${minute(run.end.at)} · ${run.end.iterations} iterations · ${run.end.why}`;
  const update = run.harness?.update?.startsWith("current") === false ? ` (${run.harness.update})` : "";
  return `${minute(run.startedAt)}  ${run.loop.padEnd(8)} ${(run.harness?.version ?? "no version").padEnd(16)} ${run.outcome}${ended}${update}`;
}

async function main(argv: string[]): Promise<number> {
  let values: { loop?: string; version?: string; failed?: boolean; limit?: string; json?: boolean };
  try {
    values = parseArgs({
      args: argv,
      options: { loop: { type: "string" }, version: { type: "string" }, failed: { type: "boolean" }, limit: { type: "string" }, json: { type: "boolean" } },
    }).values;
    if (values.limit !== undefined && !/^[1-9]\d*$/.test(values.limit)) throw new Error("--limit takes a positive whole number");
  } catch (error) {
    console.error(`run-log: ${(error as Error).message.split("\n")[0]}; usage: run-log.ts [--loop <name>] [--version <v412>] [--failed] [--limit <n>] [--json]`);
    return 2;
  }
  // Loaded here: the loop state imports this module for its writer.
  const { registeredWorktrees, supervisorPidMatches } = await import("./loop-state");
  const { projectRoot } = await import("./paths");
  const all = registeredWorktrees(process.env.RALPH_STATE_ROOT ?? projectRoot()).flatMap((worktree) =>
    runsOf(worktree, (pid) => supervisorPidMatches(pid, worktree)),
  );
  const runs = filterRuns(all, { loop: values.loop, version: values.version, failed: values.failed, limit: Number(values.limit ?? 50) });
  if (values.json) console.log(JSON.stringify({ version: 1, runs }, null, 2));
  else console.log(runs.length === 0 ? "No runs are recorded." : runs.map(describeRun).join("\n"));
  return 0;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
