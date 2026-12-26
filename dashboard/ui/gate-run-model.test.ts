// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { GateRunView } from "../contracts";
import {
  formatGateDuration,
  formatGateElapsed,
  gateRunAllSummary,
  gateRunAvailability,
  gateRunFailed,
  gateRunLine,
  gateRunningSince,
  gateRunResult,
  gateRunStatus,
  gateWaitingFor,
  keepPolling,
} from "./gate-run-model";

function run(overrides: Partial<GateRunView> = {}): GateRunView {
  return {
    gate: "test",
    command: "bun run test",
    state: "passed",
    startedAt: "2026-11-04T15:00:00.000Z",
    durationMs: 12_345,
    exitCode: 0,
    output: "ok\n",
    truncated: false,
    limitMs: 600_000,
    error: null,
    ...overrides,
  };
}

const IDLE = { disabled: false, why: null, pending: false };

// A stub formatter: the page passes its global-zone `tf.stamp`; the model only routes through it.
const STAMP = (iso: string): string => `at ${iso}`;

describe("gateRunStatus", () => {
  it("words and colours a timeout as its own outcome, not as a failure", () => {
    expect(gateRunStatus("timeout")).toEqual({ label: "Timed out", tone: "warn" });
    expect(gateRunStatus("failed")).toEqual({ label: "Failed", tone: "bad" });
    expect(gateRunStatus("passed")).toEqual({ label: "Passed", tone: "good" });
    expect(gateRunStatus("running")).toEqual({ label: "Running", tone: "info" });
    expect(gateRunStatus("stopped")).toEqual({ label: "Stopped", tone: "warn" });
  });
});

describe("formatGateDuration", () => {
  it("is precise for a quick gate and coarse for a slow one", () => {
    expect(formatGateDuration(850)).toBe("850 ms");
    expect(formatGateDuration(12_345)).toBe("12.3 s");
    expect(formatGateDuration(59_999)).toBe("59.9 s");
    expect(formatGateDuration(125_000)).toBe("2 min 5 s");
    expect(formatGateDuration(120_000)).toBe("2 min");
    expect(formatGateDuration(3_780_000)).toBe("1 h 3 min");
    expect(formatGateDuration(-1)).toBe("unknown");
  });
});

describe("gateRunResult", () => {
  it("shows a finished run on its own gate only", () => {
    expect(gateRunResult(run(), "lint", STAMP)).toBeNull();
    expect(gateRunResult(null, "test", STAMP)).toBeNull();
    expect(gateRunResult(run(), "test", STAMP)).toEqual({
      label: "Passed",
      tone: "good",
      exit: "exit 0",
      duration: "12.3 s",
      started: "at 2026-11-04T15:00:00.000Z",
      failed: false,
      error: null,
      output: "ok\n",
      truncated: false,
    });
  });

  it("routes the start through the page's formatter and shows a dash for an unreadable one", () => {
    expect(gateRunResult(run({ startedAt: "not a date" }), "test", STAMP)?.started).toBe("-");
  });

  it("has no exit code or duration while running", () => {
    const result = gateRunResult(run({ state: "running", durationMs: null, exitCode: null }), "test", STAMP);
    expect(result).toMatchObject({ label: "Running", exit: null, duration: null });
  });

  it("says a timed-out run was stopped at its limit", () => {
    const result = gateRunResult(run({ state: "timeout", exitCode: null, durationMs: 600_010 }), "test", STAMP);
    expect(result).toMatchObject({ label: "Timed out", tone: "warn", exit: "stopped after 10 min" });
  });

  it("carries a spawn error and a failed run's missing exit code", () => {
    const result = gateRunResult(run({ state: "failed", exitCode: null, error: "spawn ENOENT" }), "test", STAMP);
    expect(result).toMatchObject({ label: "Failed", exit: "no exit code", error: "spawn ENOENT" });
  });
});

describe("gateRunAvailability", () => {
  it("is offered when nothing runs", () => {
    expect(gateRunAvailability(null, IDLE)).toEqual({ disabled: false, why: null });
    expect(gateRunAvailability(run(), IDLE)).toEqual({ disabled: false, why: null });
  });

  it("says the remote page's reason first", () => {
    const remote = { disabled: true, why: "Local dashboard only", pending: false };
    expect(gateRunAvailability(run({ state: "running" }), remote)).toEqual({ disabled: true, why: "Local dashboard only" });
  });

  it("is refused for every gate while one runs, naming it", () => {
    expect(gateRunAvailability(run({ state: "running" }), IDLE)).toEqual({ disabled: true, why: "gate 'test' is running" });
  });

  it("is held while a press is being sent", () => {
    expect(gateRunAvailability(null, { ...IDLE, pending: true })).toEqual({ disabled: true, why: "starting a run" });
  });
});

describe("keepPolling", () => {
  it("polls only while a run is in flight", () => {
    expect(keepPolling(null)).toBe(false);
    expect(keepPolling(run({ state: "running" }))).toBe(true);
    for (const state of ["passed", "failed", "timeout"] as const) expect(keepPolling(run({ state }))).toBe(false);
  });
});

describe("formatGateElapsed", () => {
  it("counts minutes and seconds since the start", () => {
    const start = "2026-11-04T15:00:00.000Z";
    expect(formatGateElapsed(start, Date.parse(start) + 23_400)).toBe("0:23");
    expect(formatGateElapsed(start, Date.parse(start) + 125_000)).toBe("2:05");
  });
  it("never goes negative or reads an unreadable start", () => {
    expect(formatGateElapsed("2026-11-04T15:00:00.000Z", 0)).toBe("0:00");
    expect(formatGateElapsed("soon", 1)).toBe("0:00");
  });
});

describe("gateWaitingFor", () => {
  it("names the gate another row waits on", () => {
    expect(gateWaitingFor(run({ state: "running", gate: "lint" }), "test")).toBe("Waits for lint");
  });
  it("is null for the running gate itself, a settled run or none", () => {
    expect(gateWaitingFor(run({ state: "running", gate: "test" }), "test")).toBeNull();
    expect(gateWaitingFor(run({ state: "failed", gate: "lint" }), "test")).toBeNull();
    expect(gateWaitingFor(null, "test")).toBeNull();
  });
});

describe("gateRunFailed", () => {
  it("is a failure or a timeout, not a pass or a run in flight", () => {
    expect(gateRunFailed(run({ state: "failed" }))).toBe(true);
    expect(gateRunFailed(run({ state: "timeout" }))).toBe(true);
    expect(gateRunFailed(run({ state: "passed" }))).toBe(false);
    expect(gateRunFailed(run({ state: "running" }))).toBe(false);
    expect(gateRunFailed(null)).toBe(false);
  });
});

describe("a stopped run", () => {
  it("says it was stopped from the page, and is no failure", () => {
    const stopped = run({ state: "stopped", exitCode: null, durationMs: 4_000 });
    expect(gateRunResult(stopped, "test", STAMP)).toMatchObject({ label: "Stopped", exit: "stopped from the page", failed: false });
    expect(gateRunFailed(stopped)).toBe(false);
  });
});

describe("Run all", () => {
  const all = (overrides: Partial<GateRunView> = {}): GateRunView =>
    run({
      gate: "test",
      state: "running",
      durationMs: null,
      exitCode: null,
      output: "--- lint: bun run lint\nok\n--- test: bun run test\n",
      sequence: [
        { gate: "lint", command: "bun run lint", state: "passed", startedAt: null, durationMs: 2_000, exitCode: 0 },
        { gate: "test", command: "bun run test", state: "running", startedAt: null, durationMs: null, exitCode: null },
        { gate: "build", command: "bun run build", state: "queued", startedAt: null, durationMs: null, exitCode: null },
      ],
      ...overrides,
    });

  it("gives every gate of the run its own step, and the output to the gate it is on", () => {
    expect(gateRunResult(all(), "lint", STAMP)).toMatchObject({ label: "Passed", exit: "exit 0", duration: "2.0 s", output: "" });
    expect(gateRunResult(all(), "test", STAMP)).toMatchObject({ label: "Running", exit: null, output: expect.stringContaining("--- test") });
    expect(gateRunResult(all(), "build", STAMP)).toMatchObject({ label: "Queued", exit: null, duration: null, started: null });
    expect(gateRunResult(all(), "deploy", STAMP)).toBeNull();
  });

  it("lets a gate the run will reach read its step rather than wait", () => {
    expect(gateWaitingFor(all(), "build")).toBeNull();
    expect(gateWaitingFor(all(), "deploy")).toBe("Waits for test");
  });

  it("sums the run up above the gates", () => {
    expect(gateRunAllSummary(all())).toBe("Run all: 1 of 3 passed, running test");
    expect(gateRunAllSummary(run())).toBeNull();
    const failed = all({
      state: "failed",
      exitCode: 1,
      sequence: [
        { gate: "lint", command: "bun run lint", state: "passed", startedAt: null, durationMs: 2_000, exitCode: 0 },
        { gate: "test", command: "bun run test", state: "failed", startedAt: null, durationMs: 9_000, exitCode: 1 },
        { gate: "build", command: "bun run build", state: "skipped", startedAt: null, durationMs: null, exitCode: null },
      ],
    });
    expect(gateRunAllSummary(failed)).toBe("Run all: 1 of 3 passed, failed at test");
    expect(gateRunResult(failed, "build", STAMP)).toMatchObject({ label: "Skipped", failed: false });
    expect(gateRunResult(failed, "test", STAMP)).toMatchObject({ failed: true });
  });
});

describe("gateRunningSince", () => {
  it("times a Run all gate from its own start, and a single run from the run's", () => {
    const all = run({
      state: "running",
      startedAt: "2026-11-04T15:00:00.000Z",
      sequence: [
        { gate: "lint", command: "x", state: "passed", startedAt: "2026-11-04T15:00:00.000Z", durationMs: 40_000, exitCode: 0 },
        { gate: "test", command: "y", state: "running", startedAt: "2026-11-04T15:00:40.000Z", durationMs: null, exitCode: null },
      ],
    });
    expect(gateRunningSince(all, "test")).toBe("2026-11-04T15:00:40.000Z");
    expect(formatGateElapsed(gateRunningSince(all, "test"), Date.parse("2026-11-04T15:00:45.000Z"))).toBe("0:05");
    expect(gateRunningSince(run({ state: "running" }), "test")).toBe("2026-11-04T15:00:00.000Z");
  });
});

describe("gateRunLine", () => {
  const START = "2026-11-04T15:00:00.000Z";
  const line = (view: GateRunView | null, after = 0, over: { known?: boolean; problem?: string | null } = {}) =>
    gateRunLine({ run: view, known: true, problem: null, now: Date.parse(START) + after, ...over });
  const all = (state: GateRunView["state"]): GateRunView =>
    run({
      state,
      sequence: (["passed", "passed", state, "skipped", "skipped"] as const).map((step, index) => ({
        gate: ["lint", "typecheck", "test", "build", "docs"][index]!,
        command: "x",
        state: state === "passed" ? "passed" : step,
        startedAt: index === 2 ? "2026-11-04T15:00:40.000Z" : null,
        durationMs: null,
        exitCode: null,
      })),
    });

  it("tells no run yet from one that was not read", () => {
    expect(line(null)).toEqual({ text: "Not run yet", tone: "quiet" });
    expect(line(null, 0, { problem: "offline" })).toEqual({ text: "Not run yet", tone: "quiet" });
    expect(line(null, 0, { known: false, problem: "offline" })).toEqual({ text: "Last run unknown", tone: "quiet" });
    expect(line(null, 0, { known: false })).toEqual({ text: "Reading the last run", tone: "quiet" });
  });

  it("counts a run in flight in whole seconds", () => {
    const running = run({ state: "running" });
    expect(line(running, 21_900)).toEqual({ text: "Running test, 21 s", tone: "info" });
    expect(line(running, 65_000).text).toBe("Running test, 1 min 5 s");
    expect(line(running, 3_780_000).text).toBe("Running test, 1 h 3 min");
    expect(line(running, -5_000).text).toBe("Running test, 0 s");
    expect(line(run({ state: "running", startedAt: "soon" }), 5_000).text).toBe("Running test, 0 s");
  });

  it("counts a Run all from the start of the gate it is on", () => {
    expect(line(all("running"), 45_000)).toEqual({ text: "Running test, 5 s", tone: "info" });
  });

  it("says how far a Run all got", () => {
    expect(line(all("passed"))).toEqual({ text: "5 of 5 passed", tone: "good" });
    expect(line(all("failed"))).toEqual({ text: "Failed at test, 2 of 5 passed", tone: "bad" });
    expect(line(all("timeout"))).toEqual({ text: "Timed out at test, 2 of 5 passed", tone: "warn" });
    expect(line(all("stopped"))).toEqual({ text: "Stopped at test, 2 of 5 passed", tone: "warn" });
  });

  it("names the gate of a single run", () => {
    expect(line(run())).toEqual({ text: "test passed", tone: "good" });
    expect(line(run({ state: "failed" }))).toEqual({ text: "test failed", tone: "bad" });
    expect(line(run({ state: "timeout" }))).toEqual({ text: "test timed out", tone: "warn" });
    expect(line(run({ state: "stopped" }))).toEqual({ text: "test stopped", tone: "warn" });
  });
});
