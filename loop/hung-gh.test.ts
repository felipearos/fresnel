// @vitest-environment node
/**
 * A `gh` that never answers and ignores SIGTERM (#1250). The ci-doctor's and
 * the pr-medic's gates must get their poll back and then hear a waiting Stop:
 * the gate runner looks for one only between polls. The review threads' reader
 * and the synchronous readers a poll reaches are here too, over the same fake.
 */
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ciDoctorGate, poll as doctorPoll, scanOnce, type PollDeps as DoctorDeps } from "../ci-doctor/gate";
import { ghRunner, type Gh } from "../ci-doctor/gh";
import { runGh } from "../ci/check-reading";
import { runGhForLogs } from "../ci/gh-actions-log";
import { classifyRateLimit } from "../frontier/github-rate-limit";
import { poll as medicPoll, prMedicGate, type PollDeps as MedicDeps } from "../pr-medic/gate";
import { gh as threadsGh } from "../review/review-threads";
import { subprocessSuite } from "../test-support/test-timeouts";
import { runGate, type GateDefinition, type GateOutcome, type GateWorld } from "./gate-runner";

subprocessSuite("a fake gh that never ends and ignores SIGTERM");

/** Long enough for the fake to set its trap on most hosts; if it had not, the call ends sooner and the same way. */
const LIMIT = 2000;
const LIMITS = { timeoutMs: LIMIT, graceMs: 100 };
const T0 = Date.parse("2026-12-28T03:00:00.000Z");

let dir = "";
const starts = (): number[] => {
  const file = join(dir, "starts");
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map(Number) : [];
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "hung-gh-"));
  writeFileSync(
    join(dir, "gh"),
    ["#!/usr/bin/env bash", "trap '' TERM", `echo $$ >> "${dir}/starts"`, "while :; do sleep 0.05; done", ""].join("\n"),
  );
  chmodSync(join(dir, "gh"), 0o755);
  vi.stubEnv("PATH", `${dir}:${process.env.PATH ?? ""}`);
  // A project of its own with no config, so `gh issue` goes out as it came.
  vi.stubEnv("RALPH_PROJECT", dir);
});

afterEach(() => {
  vi.unstubAllEnvs();
  for (const pid of starts()) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone, which is what most of these tests prove.
    }
  }
  rmSync(dir, { recursive: true, force: true });
});

const hungGh: Gh = (args) => ghRunner(args, LIMITS);

/** Runs the gate with a Stop already waiting, and gives how it ended and what it said. */
async function withStopWaiting(gate: GateDefinition): Promise<{ outcome: GateOutcome; said: string }> {
  const out: string[] = [];
  const world: GateWorld = {
    now: () => new Date(T0),
    nap: async () => {},
    controlPending: () => true,
    supervisorGone: () => false,
    env: {},
    ppid: 1,
    out: (line) => out.push(line),
    err: () => {},
  };
  const outcome = await runGate(gate, ["300"], world);
  return { outcome, said: out.join("\n") };
}

describe("a gate whose gh never answers", () => {
  const doctor = (scan: DoctorDeps["scan"]): DoctorDeps => ({
    gh: hungGh,
    scan,
    notify: () => {},
    now: () => T0,
    storePath: join(dir, "ralph", "ci-health.json"),
    loop: "doco",
    run: "run-a",
    coders: ["ralph"],
  });

  it("ci-doctor: finishes its poll, unread and not throttled, and answers the Stop", async () => {
    const polls: Awaited<ReturnType<typeof doctorPoll>>[] = [];
    const deps = doctor(async () => ({ ok: true, why: "" }));
    const gate = ciDoctorGate({
      configured: null,
      poll: async (cached) => {
        const polled = await doctorPoll(deps, cached);
        polls.push(polled);
        return polled;
      },
    });
    const { outcome } = await withStopWaiting(gate);
    expect(outcome).toEqual({ kind: "control" });
    expect(polls).toHaveLength(1);
    expect(polls[0]!.calls).toBeGreaterThan(0);
    // `toEqual`: a `throttled` beside these would fail it.
    expect(polls[0]!.verdict.unread).toEqual({ source: "GitHub", detail: expect.stringContaining("timed out after 2s") });
  });

  it("ci-doctor: also when it is the scan of GitHub Actions that hangs", async () => {
    const env = { RALPH_PROJECT_REPO: "acme/web", RALPH_REQUIRED_CHECKS: "test" };
    // Counted here: on a loaded host the fake may be ended before it can record its start.
    let calls = 0;
    const deps = doctor(() =>
      scanOnce(join(dir, "ci-health.json"), dir, env, (args) => {
        calls += 1;
        return runGhForLogs(args, LIMIT);
      }),
    );
    const { outcome, said } = await withStopWaiting(ciDoctorGate({ configured: null, poll: (cached) => doctorPoll(deps, cached) }));
    expect(outcome).toEqual({ kind: "control" });
    expect(said).toContain("GitHub Actions could not be read");
    expect(calls).toBeGreaterThan(0);
  });

  it("pr-medic: finishes its poll, unread and not throttled, and answers the Stop", async () => {
    const deps: MedicDeps = {
      gh: hungGh,
      now: () => T0,
      storePath: join(dir, "ci-health.json"),
      rules: {
        loop: "medi",
        loops: ["ralph", "medi"],
        medics: ["medi"],
        branches: ["someone/*"],
        quietMinutes: 15,
        maxPushes: 3,
        requiredChecks: ["test"],
        rescues: true,
      },
      known: async () => ({ kind: "unknown", why: "not a known flake" }),
      withLock: (critical) => critical(),
      unattended: () => null,
    };
    const polls: Awaited<ReturnType<typeof medicPoll>>[] = [];
    const gate = prMedicGate({
      loop: "medi",
      poll: async (cached) => {
        const polled = await medicPoll(deps, cached);
        polls.push(polled);
        return polled;
      },
    });
    const { outcome } = await withStopWaiting(gate);
    expect(outcome).toEqual({ kind: "control" });
    expect(polls).toHaveLength(1);
    expect(polls[0]!.verdict.unread).toEqual({ source: "GitHub", detail: expect.stringContaining("timed out after 2s") });
  });
});

describe("the other readers", () => {
  it("review threads: fails after its limit, once, and not as a throttle", async () => {
    const started = Date.now();
    const failure = await threadsGh(["api", "graphql", "-f", "query=rate limit exceeded"], LIMITS).then(
      () => null,
      (error: unknown) => error as Error & { stdout: string },
    );
    // Timers may fire a millisecond early against the wall clock.
    expect(Date.now() - started).toBeGreaterThanOrEqual(LIMIT - 10);
    expect(failure?.message).toBe("gh api graphql failed: timed out after 2s; if it was a write, it may have landed");
    expect(failure?.stdout).toBe("");
    expect(classifyRateLimit(failure!.message)).toBeNull();
    expect(starts().length).toBeLessThanOrEqual(1);
    for (const pid of starts()) await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), 20_000);
  });

  it("the synchronous ones a poll reaches are ended although gh ignores SIGTERM", () => {
    for (const read of [runGh, runGhForLogs]) {
      const result = read(["api", "x"], LIMIT);
      expect(result.status).toBeNull();
      expect((result.error as NodeJS.ErrnoException).code).toBe("ETIMEDOUT");
    }
    for (const pid of starts()) expect(() => process.kill(pid, 0)).toThrow();
  });
});
