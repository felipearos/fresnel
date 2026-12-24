/** The run log, from the loop state's own changes and as its CLI reads it back. */
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { scratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";
import { applyRecord, type LoopState, type RecordPatch } from "./loop-state";
import { describeRun, filterRuns, harnessFromEnv, logChange, parseRuns, RUN_LOG_RELATIVE_PATH, runsOf } from "./run-log";

subprocessSuite("git and bun");

const HARNESS = { version: "v412-abc1234", commit: "a".repeat(40), update: "updated: from v398-1234567" };
const base = (run: string) => ({ run, loop: "ralph", pid: 7, host: "h", worktree: "/w" });
const at = (minute: number): string => `2026-12-23T10:${String(minute).padStart(2, "0")}:00.000Z`;

/** A loop's records written one after the other, as `ralph.sh` writes them. */
function recorded(root: string) {
  let state: LoopState | null = null;
  return (run: string, minute: number, patch: RecordPatch): LoopState => {
    const next = applyRecord(state, patch, base(run), at(minute));
    logChange(root, state, next);
    state = next;
    return next;
  };
}

describe("what is logged", () => {
  it("is a run's first record and its first ending, and nothing between them", () => {
    const root = scratchDir("run-log-");
    const record = recorded(root);
    record("r1", 0, { event: "supervisor-start", harness: HARNESS });
    record("r1", 1, { event: "iteration-start", iteration: { index: 3, max: 50 } });
    // A pull under a running loop does not change what it runs.
    expect(record("r1", 2, { event: "iteration-end", harness: { version: "v999-x", commit: "b" } }).harness).toEqual(HARNESS);
    record("r1", 3, { event: "no-sigil", stop: { kind: "failed", why: "no sigil" } });
    record("r1", 4, { event: "interrupted", stop: { kind: "interrupted", why: "by hand" } });
    expect(record("r2", 5, { event: "supervisor-start" }).harness).toBeUndefined();

    expect(parseRuns(readFileSync(join(root, RUN_LOG_RELATIVE_PATH), "utf8"))).toEqual([
      { run: "r1", loop: "ralph", pid: 7, startedAt: at(0), harness: HARNESS, end: { at: at(3), kind: "failed", why: "no sigil", iterations: 3 } },
      { run: "r2", loop: "ralph", pid: 7, startedAt: at(5), harness: null, end: null },
    ]);
  });

  it("never costs the record it follows", () => {
    const root = scratchDir("run-log-");
    writeFileSync(join(root, ".ralph"), "a file where the directory goes");
    expect(() => recorded(root)("r1", 0, { event: "supervisor-start" })).not.toThrow();
  });

  it("takes the harness from what ralph.sh exports, and none from half of it", () => {
    const env = { RALPH_HARNESS_VERSION: HARNESS.version, RALPH_HARNESS_COMMIT: HARNESS.commit };
    expect(harnessFromEnv(env)).toEqual({ version: HARNESS.version, commit: HARNESS.commit });
    expect(harnessFromEnv({ ...env, RALPH_HARNESS_UPDATE: "current" })).toMatchObject({ update: "current" });
    expect(harnessFromEnv({ ...env, RALPH_HARNESS_UPDATE: "updated", RALPH_HARNESS_UPDATE_DETAIL: "from v398-1234567" })).toEqual(HARNESS);
    expect(harnessFromEnv({ RALPH_HARNESS_UPDATE: "unknown", RALPH_HARNESS_VERSION: "v1" })).toBeNull();
  });
});

describe("reading it back", () => {
  it("skips a line that is not one, and an ending with no start", () => {
    const start = { v: 1, event: "start", run: "r", loop: "ralph", at: at(0) };
    const text = ["{half", "null", "[]", JSON.stringify({ ...start, v: 2 }), JSON.stringify({ v: 1, event: "end", run: "gone", kind: "failed", at: at(1) }), JSON.stringify({ ...start, harness: { version: 4 } })].join("\n");
    expect(parseRuns(text)).toEqual([{ run: "r", loop: "ralph", pid: null, startedAt: at(0), harness: null, end: null }]);
  });

  it("calls a run with no ending running only when it is the newest and its supervisor lives", () => {
    const root = scratchDir("run-log-");
    const record = recorded(root);
    record("r1", 0, { event: "supervisor-start", harness: HARNESS });
    record("r2", 1, { event: "supervisor-start", harness: { version: "v41-abc1234", commit: "b".repeat(40) } });
    const outcomes = (liveness: "alive" | "dead" | "unknown") => runsOf(root, () => liveness).map((run) => run.outcome);
    expect(outcomes("alive")).toEqual(["died", "running"]);
    expect(outcomes("dead")).toEqual(["died", "died"]);
    expect(outcomes("unknown")).toEqual(["died", "unknown"]);
    expect(runsOf(join(root, "missing"), () => "alive")).toEqual([]);

    const runs = runsOf(root, () => "alive");
    expect(filterRuns(runs, {}).map((run) => run.run)).toEqual(["r2", "r1"]);
    // `v41` is not the start of `v412`.
    expect(filterRuns(runs, { version: "v41" }).map((run) => run.run)).toEqual(["r2"]);
    expect(filterRuns(runs, { version: "aaaaaaa" }).map((run) => run.run)).toEqual(["r1"]);
    expect(filterRuns(runs, { failed: true }).map((run) => run.run)).toEqual(["r1"]);
    expect(filterRuns(runs, { loop: "rafa" })).toEqual([]);
    expect(filterRuns(runs, { limit: 1 })).toHaveLength(1);
    expect(describeRun(runs[0]!)).toBe("2026-12-23 10:00  ralph    v412-abc1234     died (updated: from v398-1234567)");
  });

  it("lists the runs of every worktree of the project, newest first", () => {
    const root = scratchDir("run-log-");
    const [main, other] = [join(root, "main"), join(root, "other")];
    const env = { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1" };
    const run = (command: string, args: string[], cwd: string) => spawnSync(command, args, { cwd, encoding: "utf8", env });
    mkdirSync(main);
    run("git", ["init", "-q"], main);
    run("git", ["-c", "user.name=t", "-c", "user.email=t@example.org", "commit", "-q", "--allow-empty", "-m", "a"], main);
    run("git", ["worktree", "add", "-q", "--detach", other], main);
    for (const [dir, name, minute] of [[main, "ralph", 0], [other, "rafa", 5]] as const) {
      mkdirSync(join(dir, ".ralph", "logs"), { recursive: true });
      appendFileSync(join(dir, RUN_LOG_RELATIVE_PATH), `${JSON.stringify({ v: 1, event: "start", run: `${name}-1`, loop: name, pid: null, at: at(minute), harness: HARNESS })}\n`);
    }
    expect(existsSync(join(other, ".git"))).toBe(true);
    const cli = (...args: string[]) => run("bun", [join(import.meta.dirname, "run-log.ts"), ...args], main);
    expect((JSON.parse(cli("--json").stdout) as { runs: { run: string }[] }).runs.map((entry) => entry.run)).toEqual(["rafa-1", "ralph-1"]);
    expect(cli("--loop", "ralph").stdout.trim().split("\n")).toHaveLength(1);
    expect(cli("--version", "v1")).toMatchObject({ status: 0, stdout: "No runs are recorded.\n" });
    expect(cli("--limit", "0")).toMatchObject({ status: 2, stdout: "" });
  });
});
