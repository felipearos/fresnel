// @vitest-environment node
/**
 * What `ci/pr-wait.ts` promises the supervisor: an outcome for every ending, the
 * failing checks with their links on red, and never a green read off a head
 * the session did not push. The reader is injected, so the polling is under
 * test against sequences of real `gh pr view` shapes.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { fixtureGitEnv } from "../test-support/test-git-env";
import { fileScratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";
import {
  absentRequired,
  isConflicting,
  judgeCi,
  handsOffFromEnv,
  parseArgs,
  parseCheck,
  parseRestSnapshot,
  parseSnapshot,
  readSnapshot,
  relevantChecks,
  requiredFromBase,
  resolveRequired,
  wait,
  type Check,
  type Gh,
  type Options,
  type PrSnapshot,
  type Read,
} from "./pr-wait";
import { judgeChecks } from "./check-reading";
import { actionsCancelProbe, cancelProbe } from "./ci-queue-probe";
import type { ActionsJob, ActionsRun } from "./gh-actions-log";
import { MAX_CONSECUTIVE_FAILURES } from "./merge-wait";

subprocessSuite("git");

const run = (name: string, status: string, conclusion: string | null = null) => ({
  __typename: "CheckRun",
  name,
  status,
  conclusion,
  detailsUrl: `https://ci.example/${name}`,
});
const context = (name: string, state: string) => ({
  __typename: "StatusContext",
  context: name,
  state,
  targetUrl: `https://ci.example/${name}`,
});

const snapshot = (over: Partial<PrSnapshot> = {}): PrSnapshot => ({
  state: "OPEN",
  mergedAt: null,
  labels: [],
  head: "abc",
  checks: [],
  ...over,
});

const options = (over: Partial<Options> = {}): Options => ({
  pr: "7",
  mode: "ci",
  repo: null,
  head: null,
  required: [],
  ciTimeoutSeconds: 60,
  queueTimeoutSeconds: 60,
  intervalSeconds: 0,
  gracePolls: 2,
  labels: { queued: "queued", dequeued: "dequeued" },
  ...over,
});

/** A reader that answers from a list, repeating the last answer forever. */
const sequence = (reads: Array<PrSnapshot | "fail">): ((pr: string, repo: string | null) => Read) => {
  let i = 0;
  return () => {
    const next = reads[Math.min(i, reads.length - 1)]!;
    i += 1;
    return next === "fail" ? { ok: false, error: "boom" } : { ok: true, snapshot: next };
  };
};

describe("reading checks", () => {
  it.each([
    [run("build", "IN_PROGRESS"), "pending"],
    [run("build", "QUEUED"), "pending"],
    [run("build", "COMPLETED", "SUCCESS"), "pass"],
    [run("build", "COMPLETED", "SKIPPED"), "skip"],
    [run("build", "COMPLETED", "NEUTRAL"), "skip"],
    [run("build", "COMPLETED", "FAILURE"), "fail"],
    [run("build", "COMPLETED", "TIMED_OUT"), "fail"],
    [run("build", "COMPLETED", "CANCELLED"), "fail"],
    [context("buildkite/loggd", "PENDING"), "pending"],
    [context("buildkite/loggd", "SUCCESS"), "pass"],
    [context("buildkite/loggd", "FAILURE"), "fail"],
    [context("buildkite/loggd", "ERROR"), "fail"],
  ])("%o reads as %s", (raw, state) => {
    expect(parseCheck(raw)?.state).toBe(state);
  });

  it("parses the snapshot gh returns", () => {
    const parsed = parseSnapshot(
      JSON.stringify({
        state: "OPEN",
        mergedAt: null,
        labels: [{ name: "queued" }],
        headRefOid: "abc",
        statusCheckRollup: [context("buildkite/loggd", "FAILURE")],
      }),
    );
    expect(parsed).toEqual({
      state: "OPEN",
      mergedAt: null,
      labels: ["queued"],
      head: "abc",
      checks: [{ name: "buildkite/loggd", state: "fail", url: "https://ci.example/buildkite/loggd" }],
    });
    expect(parseSnapshot("not json")).toBeNull();
    expect(parseSnapshot(JSON.stringify({ state: "WEIRD", labels: [] }))).toBeNull();
  });

  it("judges only the required checks, and a missing one is pending", () => {
    const checks = [
      { name: "Mergify Merge Queue", state: "pending" as const, url: null },
      { name: "Vercel", state: "pass" as const, url: null },
    ];
    expect(relevantChecks(checks, ["buildkite/loggd", "Vercel"])).toEqual([
      { name: "buildkite/loggd", state: "pending", url: null },
      { name: "Vercel", state: "pass", url: null },
    ]);
    expect(relevantChecks(checks, [])).toEqual(checks);
  });

  it.each([
    [[], 1, "wait"],
    [[], 2, "no-checks"],
    [[{ state: "pending" }, { state: "fail" }], 5, "wait"],
    [[{ state: "pass" }, { state: "fail" }], 1, "red"],
    [[{ state: "pass" }, { state: "skip" }], 1, "green"],
  ])("checks %o on poll %d → %s", (states, polls, verdict) => {
    const checks = states.map((check, i) => ({ name: `c${i}`, url: null, ...check })) as never;
    expect(judgeCi(checks, polls, 2)).toBe(verdict);
  });
});

describe("waiting", () => {
  it("waits out pending checks, then reports red with the failing check's link", async () => {
    const result = await wait(
      options({ required: ["buildkite/loggd"] }),
      sequence([
        snapshot({ checks: [] }),
        snapshot({ checks: [{ name: "buildkite/loggd", state: "pending", url: null }] }),
        snapshot({ checks: [{ name: "buildkite/loggd", state: "fail", url: "https://bk/1840" }] }),
      ]),
    );
    expect(result).toMatchObject({
      outcome: "red",
      polls: 3,
      checks: [{ name: "buildkite/loggd", state: "fail", url: "https://bk/1840" }],
      detail: "failed: buildkite/loggd",
    });
  });

  it("ignores a queue's own pending check-run when judging CI", async () => {
    const result = await wait(
      options({ required: ["Vercel"] }),
      sequence([
        snapshot({
          checks: [
            { name: "Vercel", state: "pass", url: null },
            { name: "Mergify Merge Queue", state: "pending", url: null },
          ],
        }),
      ]),
    );
    expect(result.outcome).toBe("green");
  });

  it("never reads a green off a head the session did not push", async () => {
    const stale = snapshot({ head: "old", checks: [{ name: "Vercel", state: "pass", url: null }] });
    const result = await wait(options({ head: "new" }), sequence([stale]));
    expect(result.outcome).toBe("head-mismatch");

    const caughtUp = await wait(
      options({ head: "new" }),
      sequence([stale, snapshot({ head: "new", checks: [{ name: "Vercel", state: "fail", url: null }] })]),
    );
    expect(caughtUp.outcome).toBe("red");
  });

  it("follows a PR into the queue and reports the merge", async () => {
    const result = await wait(
      options(),
      sequence([
        snapshot({ labels: ["queued"] }),
        snapshot({ labels: ["queued"] }),
        snapshot({ state: "MERGED", mergedAt: "2026-09-19T13:55:00Z" }),
      ]),
    );
    expect(result).toMatchObject({ outcome: "merged", mode: "merge", detail: "merged 2026-09-19T13:55:00Z" });
  });

  describe("a coder that hands its PRs to the queue", () => {
    const pass = [{ name: "buildkite/loggd", state: "pass" as const, url: null }];
    const pending = [{ name: "buildkite/loggd", state: "pending" as const, url: null }];
    const waits = options({ head: "abc", required: ["buildkite/loggd"], handsOff: true });
    const merged = snapshot({ state: "MERGED", mergedAt: "2026-12-22T07:00:00Z", checks: pass });

    it("is woken when the queue took the green PR by itself between two polls", async () => {
      const reads = [snapshot({ checks: pending }), snapshot({ labels: ["queued"], checks: pass }), merged];
      const result = await wait(waits, sequence(reads));
      expect(result).toMatchObject({ outcome: "green", mode: "ci", polls: 2, head: "abc" });
      expect(result.detail).toContain("already in the merge queue");
      // Without the hand-off the same reads wait for the merge.
      expect(await wait({ ...waits, handsOff: false }, sequence(reads))).toMatchObject({ outcome: "merged", mode: "merge" });
    });

    it("still waits out a queued label left over from the previous head (#423)", async () => {
      const reads = [snapshot({ labels: ["queued"], checks: pass }), snapshot({ checks: pending }), snapshot({ checks: pass })];
      const result = await wait(waits, sequence(reads));
      expect(result).toMatchObject({ outcome: "green", polls: 3, detail: "every judged check passed" });
    });

    it("follows a queued PR to its merge when its own check is not green, or the head is not the pushed one", async () => {
      for (const odd of [snapshot({ labels: ["queued"], checks: pending }), snapshot({ labels: ["queued"], checks: pass, head: "queue-update" })]) {
        const result = await wait(waits, sequence([snapshot({ checks: pending }), odd, merged]));
        expect(result).toMatchObject({ outcome: "merged", mode: "merge" });
      }
    });

    it("waits for the merge when that is what was asked", async () => {
      const result = await wait({ ...waits, mode: "merge", head: null }, sequence([snapshot({ labels: ["queued"], checks: pass }), merged]));
      expect(result.outcome).toBe("merged");
    });

    it("is only a coder with a hand-off maximum above 0", () => {
      expect(handsOffFromEnv({ RALPH_MERGE_HANDOFF_MAX: "2", RALPH_LOOP_ROLE: "coder" })).toBe(true);
      expect(handsOffFromEnv({ RALPH_MERGE_HANDOFF_MAX: "2", RALPH_LOOP_ROLE: "pr-medic" })).toBe(false);
      for (const max of ["0", "", undefined]) {
        expect(handsOffFromEnv({ RALPH_MERGE_HANDOFF_MAX: max, RALPH_LOOP_ROLE: "coder" })).toBe(false);
      }
    });
  });

  it("reports a dequeue in merge mode, and a PR that never got in", async () => {
    const fell = await wait(options({ mode: "merge" }), sequence([snapshot({ labels: ["queued"] }), snapshot()]));
    expect(fell.outcome).toBe("dequeued");
    expect(fell.detail).toContain("left the queue");

    const never = await wait(options({ mode: "merge" }), sequence([snapshot()]));
    expect(never.outcome).toBe("dequeued");
    expect(never.detail).toContain("never entered the queue");
  });

  it("reports closed, unreadable and timeout rather than hanging", async () => {
    expect((await wait(options(), sequence([snapshot({ state: "CLOSED" })]))).outcome).toBe("closed");
    expect((await wait(options(), sequence(["fail"]))).outcome).toBe("unreadable");
    const timeout = await wait(
      options({ ciTimeoutSeconds: 0 }),
      sequence([snapshot({ checks: [{ name: "Vercel", state: "pending", url: null }] })]),
    );
    expect(timeout).toMatchObject({ outcome: "timeout", detail: "checks still pending after 0s" });
  });
});

describe("a CI deadline with a build no agent has started", () => {
  const pending = snapshot({
    checks: [{ name: "buildkite/acme", state: "pending", url: "https://buildkite.com/acme-org/acme/builds/4089" }],
  });
  const report = {
    build: 4089,
    url: null,
    waiting: { scheduled: 9 },
    ahead: [{ number: 4085, pipeline: "acme", branch: "rafa/1-x", holds: "running" as const, url: null }],
  };

  it("reports queued, naming the builds ahead, when the probe finds the build waiting", async () => {
    const seen: string[][] = [];
    const result = await wait(options({ ciTimeoutSeconds: 0, required: ["buildkite/acme"] }), sequence([pending]), async (checks) => {
      seen.push(checks.map((check) => check.name));
      return report;
    });
    expect(result.outcome).toBe("queued");
    expect(result.detail).toContain("build 4089 has no running job");
    expect(result.detail).toContain("4085 (rafa/1-x, running)");
    expect(result.queue).toEqual(report);
    // Only the pending required checks are handed to the probe.
    expect(seen).toEqual([["buildkite/acme"]]);
  });

  it("stays a timeout when the probe cannot tell, or throws", async () => {
    const opts = options({ ciTimeoutSeconds: 0 });
    expect((await wait(opts, sequence([pending]), async () => null)).outcome).toBe("timeout");
    expect(
      (
        await wait(opts, sequence([pending]), async () => {
          throw new Error("boom");
        })
      ).outcome,
    ).toBe("timeout");
    // No probe given: the outcomes from before `queued`.
    expect((await wait(opts, sequence([pending]))).outcome).toBe("timeout");
  });

  it("never probes a settled check or a merge-queue timeout", async () => {
    let calls = 0;
    const probe = async () => {
      calls += 1;
      return report;
    };
    const red = snapshot({ checks: [{ name: "buildkite/acme", state: "fail", url: null }] });
    expect((await wait(options({ ciTimeoutSeconds: 0 }), sequence([red]), probe)).outcome).toBe("red");
    const queuedPr = snapshot({ labels: ["queued"] });
    expect((await wait(options({ mode: "merge", queueTimeoutSeconds: 0 }), sequence([queuedPr]), probe)).outcome).toBe(
      "timeout",
    );
    expect(calls).toBe(0);
  });
});

const RATE_LIMITED = "GraphQL: API rate limit already exceeded for user ID 1.";

/**
 * A fake gh: each answer is keyed by the start of the joined args, and every
 * call is recorded. A string answers stdout with status 0; an Error answers a
 * failure carrying that message on stderr.
 */
const fakeGh = (answers: Array<[string, string | Error]>): { gh: Gh; calls: string[][] } => {
  const calls: string[][] = [];
  const gh: Gh = (args) => {
    calls.push(args);
    const joined = args.join(" ");
    const answer = answers.find(([prefix]) => joined.startsWith(prefix))?.[1] ?? new Error(`no fake for ${joined}`);
    return answer instanceof Error
      ? { status: 1, stdout: "", stderr: answer.message }
      : { status: 0, stdout: answer, stderr: "" };
  };
  return { gh, calls };
};

const pullJson = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ state: "open", merged_at: null, labels: [{ name: "ralph-wip" }], head: { sha: "abc" }, ...over });
const runsJson = (runs: unknown[] = []) => JSON.stringify({ total_count: runs.length, check_runs: runs });
const statusJson = (statuses: unknown[] = []) => JSON.stringify({ state: "pending", statuses });
const restRun = (name: string, status: string, conclusion: string | null) => ({
  name,
  status,
  conclusion,
  details_url: `https://ci.example/${name}`,
});
const restStatus = (name: string, state: string) => ({ context: name, state, target_url: `https://bk/${name}` });

/**
 * Two Actions runs of one workflow at one head, the older cancelled for the
 * newer (#985). The shapes are a real pull request's of 2026-12-24, cut down to
 * the fields read: GitHub listed both runs' checks on the head, and went on
 * listing them after the newer run had passed.
 */
describe("a red check of a superseded GitHub Actions run", () => {
  const REPO = "acme-org/acme";
  const OLD = 51490072375;
  const NEW = 51490320831;
  const link = (id: number, job = 1): string => `https://github.com/${REPO}/actions/runs/${id}/job/${job}`;
  const check = (id: number, state: Check["state"], name = "test"): Check => ({ name, state, url: link(id) });
  const actionsRun = (id: number, status: string, conclusion: string | null, over: Partial<ActionsRun> = {}): ActionsRun => ({
    id,
    status,
    conclusion,
    head_sha: "abc",
    workflow_id: 4245,
    ...over,
  });
  const job = (name: string, conclusion: string | null, steps: Array<string | null> = []): ActionsJob => ({
    id: 1,
    name,
    status: "completed",
    conclusion,
    steps: steps.map((step, i) => ({ name: `step ${i}`, number: i, status: "completed", conclusion: step })),
  });
  const cancelled = actionsRun(OLD, "completed", "cancelled");
  const live = actionsRun(NEW, "in_progress", null);
  const CLEAN = [job("plan", "success", ["success"]), job("suite", "cancelled", ["success", "cancelled", "skipped"]), job("test", "cancelled")];

  /** A `gh` that answers the Actions reads from these runs, and `jobs` for the cancelled one. */
  const actionsGh =
    (runs: ActionsRun[], jobs: ActionsJob[] = CLEAN, calls: string[] = []): Gh =>
    (args) => {
      const path = args[1] ?? "";
      calls.push(path);
      const answer = (body: unknown) => ({ status: 0, stdout: JSON.stringify(body), stderr: "" });
      if (path.includes("/jobs?")) return answer({ total_count: jobs.length, jobs });
      if (path.includes("/runs?head_sha=abc&")) return answer({ workflow_runs: runs });
      const one = runs.find((entry) => path === `repos/${REPO}/actions/runs/${entry.id}`);
      return one ? answer(one) : { status: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" };
    };
  const reads = (...polls: Check[][]) => {
    let poll = 0;
    return (): Read => ({ ok: true, snapshot: snapshot({ checks: polls[Math.min(poll++, polls.length - 1)]! }) });
  };
  const required = options({ required: ["test"] });
  const probed = (gh: Gh) => actionsCancelProbe(gh);

  it("keeps waiting while the newer run is in progress, though it lists no check of the name yet", async () => {
    const result = await wait(
      { ...required, ciTimeoutSeconds: 0 },
      reads([check(OLD, "fail"), check(NEW, "pending", "suite")]),
      undefined,
      probed(actionsGh([live, cancelled])),
    );
    expect(result.outcome).toBe("timeout");
    expect(result.checks).toEqual([{ name: "test", state: "pending", url: `https://github.com/${REPO}/actions/runs/${NEW}` }]);
  });

  it("stays red when a job of the cancelled run failed", async () => {
    const failed = [job("suite", "failure"), job("test", "cancelled")];
    const result = await wait(required, reads([check(OLD, "fail")]), undefined, probed(actionsGh([live, cancelled], failed)));
    expect(result).toMatchObject({ outcome: "red", polls: 1 });
  });

  it("ends green once the newer run's own check passed, the cancelled one still listed", async () => {
    const calls: string[] = [];
    const result = await wait(
      required,
      reads(
        [check(OLD, "fail")],
        [check(OLD, "fail"), check(NEW, "pending")],
        [check(OLD, "fail"), check(NEW, "pass")],
      ),
      undefined,
      probed(actionsGh([live, cancelled], CLEAN, calls)),
    );
    expect(result).toMatchObject({ outcome: "green", polls: 3 });
    expect(result.checks).toEqual([check(NEW, "pass")]);
    // The cancelled run and its jobs are read once, the newer runs on every poll.
    expect(calls.filter((path) => path.includes("/jobs?"))).toHaveLength(1);
    expect(calls.filter((path) => path.includes("head_sha="))).toHaveLength(3);
  });

  it("ends red once the newer run's own check failed", async () => {
    const failedToo = actionsRun(NEW, "completed", "failure");
    const result = await wait(
      required,
      reads([check(OLD, "fail"), check(NEW, "fail")]),
      undefined,
      probed(actionsGh([failedToo, cancelled])),
    );
    expect(result.outcome).toBe("red");
  });

  it("is green on a finished newer run, and red when that run ended without the check", async () => {
    const gh = actionsGh([actionsRun(NEW, "completed", "success"), cancelled]);
    expect((await wait(required, reads([check(OLD, "fail"), check(NEW, "pass")]), undefined, probed(gh))).outcome).toBe("green");
    // Red on the second poll: the first read of the checks may be older than the run's end.
    const without = await wait(required, reads([check(OLD, "fail"), check(NEW, "pass", "suite")]), undefined, probed(gh));
    expect(without).toMatchObject({ outcome: "red", polls: 2 });
  });

  it("is green when the newer run reported and ended between the read of the checks and that of the runs", async () => {
    const gh = actionsGh([actionsRun(NEW, "completed", "success"), cancelled]);
    const polls = reads([check(OLD, "fail")], [check(OLD, "fail"), check(NEW, "pass")]);
    expect(await wait(required, polls, undefined, probed(gh))).toMatchObject({ outcome: "green", polls: 2 });
  });

  it("waits while the cancelled run is still ending, unless a job of it failed", async () => {
    const ending = actionsRun(OLD, "in_progress", null);
    const stopping: ActionsJob = { id: 2, name: "suite", status: "in_progress", conclusion: null };
    const polls = () => reads([check(OLD, "fail")], [check(OLD, "fail"), check(NEW, "pass")]);
    const clean = actionsGh([live, ending], [job("test", "cancelled"), stopping]);
    expect(await wait(required, polls(), undefined, probed(clean))).toMatchObject({ outcome: "green", polls: 2 });
    const failed = actionsGh([live, ending], [job("lint", "failure"), job("test", "cancelled"), stopping]);
    expect(await wait(required, polls(), undefined, probed(failed))).toMatchObject({ outcome: "red", polls: 1 });
    // Nothing in it was cancelled: whatever made the check red, it was not that.
    const running = actionsGh([live, ending], [stopping]);
    expect(await wait(required, polls(), undefined, probed(running))).toMatchObject({ outcome: "red", polls: 1 });
  });

  it("goes on when a later read of the runs fails", async () => {
    let lists = 0;
    const answers = actionsGh([live, cancelled]);
    const gh: Gh = (args) =>
      args[1]!.includes("head_sha=") && ++lists === 2 ? { status: 1, stdout: "", stderr: "gh: HTTP 502" } : answers(args);
    const polls = reads([check(OLD, "fail")], [check(OLD, "fail")], [check(OLD, "fail"), check(NEW, "pass")]);
    expect(await wait(required, polls, undefined, probed(gh))).toMatchObject({ outcome: "green", polls: 3 });
  });

  it("asks afresh about a re-run of the cancelled run, whose real failure is red", async () => {
    let attempt = 1;
    const gh: Gh = (args) =>
      attempt === 1
        ? actionsGh([live, cancelled])(args)
        : actionsGh([live, actionsRun(OLD, "completed", "failure")], [job("test", "failure")])(args);
    const rerun: Check = { name: "test", state: "fail", url: link(OLD, 2) };
    const polls = reads([check(OLD, "fail")], [rerun, check(NEW, "pass")]);
    const read = (): Read => {
      const got = polls();
      if (got.ok && got.snapshot.checks.includes(rerun)) attempt = 2;
      return got;
    };
    expect(await wait(required, read, undefined, probed(gh))).toMatchObject({ outcome: "red", polls: 2 });
  });

  it("hands a queued PR over on the newer run's pass", async () => {
    const read = (): Read => ({
      ok: true,
      snapshot: snapshot({ labels: ["queued"], checks: [check(OLD, "fail"), check(NEW, "pass")] }),
    });
    const result = await wait({ ...required, handsOff: true, queueTimeoutSeconds: 0 }, read, undefined, probed(actionsGh([live, cancelled])));
    expect(result).toMatchObject({ outcome: "green", mode: "ci" });
  });

  it("does not call a partly listed head green", async () => {
    const gh = actionsGh([live, cancelled]);
    const read = (): Read => ({
      ok: true,
      snapshot: snapshot({ checks: [check(OLD, "fail"), check(NEW, "pass")], partial: true }),
    });
    expect((await wait({ ...required, ciTimeoutSeconds: 0 }, read, undefined, probed(gh))).outcome).toBe("timeout");
    // Nor does it say the newer run ended without the check.
    const ended = probed(actionsGh([actionsRun(NEW, "completed", "success"), cancelled]));
    const part = { checks: [check(OLD, "fail")], partial: true };
    await judgeChecks(part, ["test"], ended);
    expect((await judgeChecks(part, ["test"], ended)).verdict).toBe("running");
  });

  it("stays red when another required check really failed", async () => {
    const both = options({ required: ["test", "lint"] });
    const lint: Check = { name: "lint", state: "fail", url: "https://ci.example/lint" };
    const result = await wait(both, reads([check(OLD, "fail"), lint]), undefined, probed(actionsGh([live, cancelled])));
    expect(result.outcome).toBe("red");
  });

  it.each<[string, ActionsRun[], ActionsJob[]?]>([
    ["no run replaces it", [cancelled]],
    ["the other run is older", [cancelled, actionsRun(OLD - 1, "in_progress", null)]],
    ["the newer run is another workflow's", [cancelled, { ...live, workflow_id: 9 }]],
    ["the newer run is of another head", [cancelled, { ...live, head_sha: "def" }]],
    ["the run failed, not cancelled", [actionsRun(OLD, "completed", "failure"), live]],
    ["the run names no workflow", [{ ...cancelled, workflow_id: null }, { ...live, workflow_id: null }]],
    ["the run cannot be read", [live]],
    ["the run lists no jobs", [cancelled, live], []],
    ["a job timed out", [cancelled, live], [job("suite", "timed_out")]],
    ["a cancelled job had a failed step", [cancelled, live], [job("suite", "cancelled", ["failure", "cancelled"])]],
    ["a job is in a state it does not know", [cancelled, live], [job("suite", null)]],
  ])("stays red when %s", async (_why, runs, jobs) => {
    const result = await wait(required, reads([check(OLD, "fail")]), undefined, probed(actionsGh(runs, jobs)));
    expect(result).toMatchObject({ outcome: "red", polls: 1 });
  });

  it("stays red when gh answers nonsense, and asks nothing about another provider's check", async () => {
    const nonsense: Gh = () => ({ status: 0, stdout: "not json", stderr: "" });
    expect((await wait(required, reads([check(OLD, "fail")]), undefined, probed(nonsense))).outcome).toBe("red");
    const gh = vi.fn<Gh>(nonsense);
    expect(await actionsCancelProbe(gh)({ name: "test", state: "fail", url: "https://ci.example/test" })).toBeNull();
    expect(gh).not.toHaveBeenCalled();
  });

  it("is asked beside Buildkite by the probe the CI wait runs with, which counts one still red", async () => {
    const buildkite = "https://buildkite.com/acme-org/acme/builds/12";
    const build = {
      number: 12,
      state: "canceled",
      commit: "abc",
      web_url: buildkite,
      jobs: [{ id: "a", type: "script", name: "e2e", state: "canceled" }],
    };
    const fetcher = async (url: string) => new Response(JSON.stringify(url.includes("/builds/12?") ? build : [build]), { status: 200 });
    const probe = cancelProbe({ RALPH_BUILDKITE_READ_TOKEN: "bkua_test" }, fetcher, actionsGh([live, cancelled]));
    const stopped: Check = { name: "buildkite/acme", state: "fail", url: buildkite };
    const both = options({ required: ["test", "buildkite/acme"] });
    const result = await wait(both, reads([check(OLD, "fail"), check(NEW, "pass"), stopped]), undefined, probe);
    expect(result.outcome).toBe("cancelled");
    expect(result.detail).toContain("build 12 cancelled");
    expect(result.detail).not.toContain(String(OLD));
  });
});

describe("ending a CI wait that nothing will change", () => {
  const pending = (name: string) => ({ name, state: "pending" as const, url: null });
  const passed = (name: string) => ({ name, state: "pass" as const, url: null });

  it("reads mergeable and mergeStateStatus from GraphQL and from REST", () => {
    const base = { state: "OPEN", mergedAt: null, labels: [], headRefOid: "abc", statusCheckRollup: [] };
    expect(parseSnapshot(JSON.stringify({ ...base, mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" }))).toMatchObject({
      mergeable: "CONFLICTING",
      mergeStateStatus: "DIRTY",
    });
    expect(parseSnapshot(JSON.stringify({ ...base, mergeable: 3, mergeStateStatus: null }))).toMatchObject({
      mergeable: null,
      mergeStateStatus: null,
    });
    const old = parseSnapshot(JSON.stringify(base));
    expect(old).not.toBeNull();
    expect(isConflicting(old!)).toBe(false);

    const dirty = parseRestSnapshot(pullJson({ mergeable_state: "dirty", mergeable: false }), runsJson(), statusJson());
    expect(dirty).toMatchObject({ mergeStateStatus: "DIRTY", mergeable: "CONFLICTING" });
    const computing = parseRestSnapshot(pullJson({ mergeable_state: "unknown", mergeable: null }), runsJson(), statusJson());
    expect(computing).toMatchObject({ mergeStateStatus: "UNKNOWN", mergeable: "UNKNOWN" });
    expect(isConflicting(computing!)).toBe(false);
  });

  it("calls only DIRTY or CONFLICTING a conflict", () => {
    expect(isConflicting({ mergeStateStatus: "DIRTY" })).toBe(true);
    expect(isConflicting({ mergeable: "CONFLICTING" })).toBe(true);
    expect(isConflicting({ mergeStateStatus: "UNKNOWN", mergeable: "UNKNOWN" })).toBe(false);
    expect(isConflicting({ mergeStateStatus: "BLOCKED", mergeable: "MERGEABLE" })).toBe(false);
    expect(isConflicting({})).toBe(false);
  });

  it("names the absent required checks only once every check that reported has settled", () => {
    expect(absentRequired([passed("acme-review")], ["test"])).toEqual(["test"]);
    // One stale name beside a valid one: the valid one reporting is CI having run.
    expect(absentRequired([passed("buildkite/sf")], ["test", "buildkite/sf"])).toEqual(["test"]);
    // CI still at work may yet create the required check (a job that `needs:` another).
    expect(absentRequired([passed("acme-review"), pending("build")], ["test"])).toBeNull();
    expect(absentRequired([pending("test"), passed("acme-review")], ["test"])).toBeNull();
    expect(absentRequired([], ["test"])).toBeNull();
    expect(absentRequired([passed("acme-review")], [])).toBeNull();
  });

  it("ends a conflicting PR as conflicting, well before the deadline", async () => {
    const result = await wait(
      options({ required: ["test"], ciTimeoutSeconds: 3600 }),
      sequence([snapshot({ mergeStateStatus: "DIRTY", mergeable: "CONFLICTING" })]),
    );
    expect(result.outcome).toBe("conflicting");
    expect(result.polls).toBe(2);
    expect(result.detail).toContain("DIRTY");
    expect(result.detail).toContain("rebase");
  });

  it("ends a conflicting PR with no required list and no checks as conflicting, not no-checks", async () => {
    const result = await wait(options({ ciTimeoutSeconds: 3600 }), sequence([snapshot({ mergeStateStatus: "DIRTY" })]));
    expect(result.outcome).toBe("conflicting");
  });

  it("lets a required check that is running on a conflicting PR finish", async () => {
    const running = snapshot({ mergeStateStatus: "DIRTY", checks: [pending("test")] });
    const result = await wait(
      options({ required: ["test"], ciTimeoutSeconds: 3600 }),
      sequence([running, running, running, snapshot({ mergeStateStatus: "DIRTY", checks: [passed("test")] })]),
    );
    expect(result).toMatchObject({ outcome: "green", polls: 4 });
  });

  it("still judges green on a conflicting PR whose checks passed", async () => {
    const result = await wait(
      options({ required: ["test"] }),
      sequence([snapshot({ mergeStateStatus: "DIRTY", checks: [passed("test")] })]),
    );
    expect(result.outcome).toBe("green");
  });

  it("keeps waiting on a PR whose mergeability is UNKNOWN", async () => {
    const result = await wait(
      options({ required: ["test"], ciTimeoutSeconds: 0, gracePolls: 1 }),
      sequence([snapshot({ mergeStateStatus: "UNKNOWN", mergeable: "UNKNOWN" })]),
    );
    expect(result.outcome).toBe("timeout");
  });

  it("ends a head missing a required check others reported beside as missing-check", async () => {
    const result = await wait(
      options({ required: ["test"], ciTimeoutSeconds: 3600, missingPolls: 3 }),
      sequence([snapshot({ checks: [passed("acme-review"), passed("buildkite/x")] })]),
    );
    expect(result.outcome).toBe("missing-check");
    expect(result.polls).toBe(3);
    expect(result.detail).toContain("test");
    expect(result.detail).toContain("acme-review, buildkite/x");
    expect(result.detail).toContain("requiredChecks");
  });

  it("ends a stale required name listed beside a valid one as missing-check", async () => {
    const result = await wait(
      options({ required: ["test", "buildkite/sf"], ciTimeoutSeconds: 3600, missingPolls: 2 }),
      sequence([snapshot({ checks: [passed("buildkite/sf")] })]),
    );
    expect(result).toMatchObject({ outcome: "missing-check", polls: 2 });
    expect(result.detail).toContain("test");
  });

  it("keeps waiting while other checks are still running", async () => {
    const result = await wait(
      options({ required: ["test"], ciTimeoutSeconds: 0, missingPolls: 1 }),
      sequence([snapshot({ checks: [passed("acme-review"), pending("build")] })]),
    );
    expect(result.outcome).toBe("timeout");
  });

  it("restarts the count when the required check shows up", async () => {
    const absent = snapshot({ checks: [passed("acme-review")] });
    const present = snapshot({ checks: [passed("acme-review"), pending("test")] });
    const result = await wait(
      options({ required: ["test"], ciTimeoutSeconds: 3600, missingPolls: 2 }),
      sequence([absent, present, absent, absent]),
    );
    expect(result).toMatchObject({ outcome: "missing-check", polls: 4 });
  });

  it("keeps waiting on a required check that is there but pending, and on a head with no checks", async () => {
    const slow = await wait(
      options({ required: ["test"], ciTimeoutSeconds: 0, missingPolls: 1 }),
      sequence([snapshot({ checks: [passed("acme-review"), pending("test")] })]),
    );
    expect(slow.outcome).toBe("timeout");
    const empty = await wait(
      options({ required: ["test"], ciTimeoutSeconds: 0, missingPolls: 1 }),
      sequence([snapshot({ checks: [] })]),
    );
    expect(empty.outcome).toBe("timeout");
    expect((await wait(options({ missingPolls: 1 }), sequence([snapshot()]))).outcome).toBe("no-checks");
  });
});

const reader = (gh: Gh) => (pr: string, repo: string | null) => readSnapshot(pr, repo, gh);

describe("reading over REST when GraphQL is rate limited", () => {
  it("reads the PR, its check-runs and its legacy statuses, and judges green", async () => {
    const { gh, calls } = fakeGh([
      ["pr view", new Error(RATE_LIMITED)],
      ["api repos/{owner}/{repo}/pulls/7", pullJson()],
      ["api repos/{owner}/{repo}/commits/abc/check-runs", runsJson([restRun("lint", "completed", "success")])],
      ["api repos/{owner}/{repo}/commits/abc/status", statusJson([restStatus("buildkite/loggd", "success")])],
    ]);
    const result = await wait(options({ required: ["buildkite/loggd", "lint"] }), reader(gh));
    expect(result).toMatchObject({ outcome: "green", head: "abc" });
    expect(calls.map((args) => args[1])).toEqual([
      "view",
      "repos/{owner}/{repo}/pulls/7",
      "repos/{owner}/{repo}/commits/abc/check-runs?per_page=100",
      "repos/{owner}/{repo}/commits/abc/status?per_page=100",
    ]);
  });

  it("never judges missing-check on a REST page that truncated the head's checks", async () => {
    const { gh } = fakeGh([
      ["pr view", new Error(RATE_LIMITED)],
      ["api repos/{owner}/{repo}/pulls/7", pullJson()],
      // 101 check runs: the required one is on the second page, which is never read.
      ["api repos/{owner}/{repo}/commits/abc/check-runs", JSON.stringify({ total_count: 101, check_runs: [restRun("lint", "completed", "success")] })],
      ["api repos/{owner}/{repo}/commits/abc/status", statusJson()],
    ]);
    const result = await wait(options({ required: ["test"], ciTimeoutSeconds: 0, missingPolls: 1 }), reader(gh));
    expect(result.outcome).toBe("timeout");
    const statuses = parseRestSnapshot(pullJson(), runsJson(), JSON.stringify({ total_count: 150, statuses: [] }));
    expect(statuses?.partial).toBe(true);
    expect(parseRestSnapshot(pullJson(), runsJson(), statusJson())?.partial).toBeUndefined();
  });

  it("never calls a truncated page green, and says so at the deadline", async () => {
    const passed = snapshot({ checks: [{ name: "test", state: "pass", url: null }], partial: true });
    const result = await wait(options({ required: ["test"], ciTimeoutSeconds: 0 }), sequence([passed]));
    expect(result.outcome).toBe("timeout");
    expect(result.detail).toContain("listed only part of the head's checks");
  });

  it("names the repo in the REST path when one is given", () => {
    const { gh, calls } = fakeGh([
      ["pr view", new Error("was submitted too quickly")],
      ["api repos/o/r/pulls/7", pullJson()],
      ["api repos/o/r/commits/abc/check-runs", runsJson()],
      ["api repos/o/r/commits/abc/status", statusJson()],
    ]);
    expect(readSnapshot("7", "o/r", gh)).toMatchObject({ ok: true, via: "rest" });
    expect(calls[0]).toContain("--repo");
    expect(calls[1]).toEqual(["api", "repos/o/r/pulls/7"]);
  });

  it("reports red when the legacy buildkite status failed", async () => {
    const { gh } = fakeGh([
      ["pr view", new Error(RATE_LIMITED)],
      ["api repos/{owner}/{repo}/pulls/7", pullJson()],
      ["api repos/{owner}/{repo}/commits/abc/check-runs", runsJson([restRun("lint", "completed", "success")])],
      ["api repos/{owner}/{repo}/commits/abc/status", statusJson([restStatus("buildkite/loggd", "failure")])],
    ]);
    const result = await wait(options({ required: ["buildkite/loggd"] }), reader(gh));
    expect(result).toMatchObject({
      outcome: "red",
      checks: [{ name: "buildkite/loggd", state: "fail", url: "https://bk/buildkite/loggd" }],
    });
  });

  it.each([
    [restRun("b", "in_progress", null), "pending"],
    [restRun("b", "completed", "timed_out"), "fail"],
    [restRun("b", "completed", "skipped"), "skip"],
    [restRun("b", "completed", "neutral"), "skip"],
  ])("REST check-run %o reads as %s", (run, state) => {
    const { gh } = fakeGh([
      ["pr view", new Error(RATE_LIMITED)],
      ["api repos/{owner}/{repo}/pulls/7", pullJson()],
      ["api repos/{owner}/{repo}/commits/abc/check-runs", runsJson([run])],
      ["api repos/{owner}/{repo}/commits/abc/status", statusJson()],
    ]);
    const got = readSnapshot("7", null, gh);
    expect(got.ok && got.snapshot.checks[0]?.state).toBe(state);
  });

  it("maps merged_at to MERGED and closed to CLOSED", async () => {
    const answers = (pull: string): Array<[string, string | Error]> => [
      ["pr view", new Error(RATE_LIMITED)],
      ["api repos/{owner}/{repo}/pulls/7", pull],
      ["api repos/{owner}/{repo}/commits/abc/check-runs", runsJson()],
      ["api repos/{owner}/{repo}/commits/abc/status", statusJson()],
    ];
    const merged = await wait(
      options(),
      reader(fakeGh(answers(pullJson({ state: "closed", merged_at: "2026-11-04T20:00:00Z" }))).gh),
    );
    expect(merged).toMatchObject({ outcome: "merged", detail: "merged 2026-11-04T20:00:00Z" });
    const closed = await wait(options(), reader(fakeGh(answers(pullJson({ state: "closed" }))).gh));
    expect(closed.outcome).toBe("closed");
  });

  it("names when the GraphQL quota resets when REST fails too", async () => {
    const { gh } = fakeGh([
      ["pr view", new Error(RATE_LIMITED)],
      ["api repos/", new Error("HTTP 502: Bad Gateway")],
      ["api rate_limit", JSON.stringify({ resources: { graphql: { remaining: 0, reset: 1793817185 } } })],
    ]);
    const result = await wait(options(), reader(gh));
    const iso = "2026-11-04T18:33:05Z";
    expect(result.outcome).toBe("unreadable");
    expect(result.resetAt).toBe(iso);
    expect(result.detail).toContain(iso);
    expect(result.detail).toContain("HTTP 502");
  });

  it("names no reset time for a secondary limit, which refuses reads with quota left", async () => {
    const { gh } = fakeGh([
      ["pr view", new Error("You have exceeded a secondary rate limit.")],
      ["api repos/", new Error("You have exceeded a secondary rate limit.")],
      ["api rate_limit", JSON.stringify({ resources: { graphql: { remaining: 4200, reset: 1793817185 } } })],
    ]);
    const result = await wait(options(), reader(gh));
    expect(result.outcome).toBe("unreadable");
    expect(result).not.toHaveProperty("resetAt");
    expect(result.detail).toContain("failed 5 times in a row");
  });

  it("stays unreadable without a reset time when rate_limit fails as well", async () => {
    const { gh } = fakeGh([
      ["pr view", new Error(RATE_LIMITED)],
      ["api repos/", new Error("HTTP 502: Bad Gateway")],
      ["api rate_limit", new Error("HTTP 502: Bad Gateway")],
    ]);
    const result = await wait(options(), reader(gh));
    expect(result.outcome).toBe("unreadable");
    expect(result).not.toHaveProperty("resetAt");
  });

  it("does not fall back to REST for an error that is not a rate limit", async () => {
    const { gh, calls } = fakeGh([
      ["pr view", new Error("GraphQL: Could not resolve to a PullRequest with the number of 7.")],
    ]);
    const result = await wait(options(), reader(gh));
    expect(result.outcome).toBe("unreadable");
    expect(calls.every((args) => args[0] === "pr")).toBe(true);
    expect(calls.length).toBe(MAX_CONSECUTIVE_FAILURES);
  });
});

describe("the merge method", () => {
  const inQueue = (value: boolean): string => JSON.stringify({ data: { repository: { pullRequest: { isInMergeQueue: value } } } });
  const view = (over: Record<string, unknown> = {}): string =>
    JSON.stringify({ state: "OPEN", mergedAt: null, labels: [], headRefOid: "abc", statusCheckRollup: [], ...over });

  it("github-queue: isInMergeQueue flips ci to merge mode and follows it to the merge", async () => {
    const result = await wait(
      options({ method: "github-queue" }),
      sequence([
        snapshot({ inQueue: true }),
        snapshot({ inQueue: true }),
        snapshot({ state: "MERGED", mergedAt: "2026-11-24T10:00:00Z" }),
      ]),
    );
    expect(result).toMatchObject({ outcome: "merged", mode: "merge", detail: "merged 2026-11-24T10:00:00Z" });
  });

  it("github-queue: removed from the queue, and never entered it, are dequeued", async () => {
    const fell = await wait(
      options({ mode: "merge", method: "github-queue" }),
      sequence([snapshot({ inQueue: true }), snapshot({ inQueue: false })]),
    );
    expect(fell).toMatchObject({ outcome: "dequeued" });
    expect(fell.detail).toContain("removed from GitHub's merge queue");

    const never = await wait(options({ mode: "merge", method: "github-queue" }), sequence([snapshot({ inQueue: false })]));
    expect(never).toMatchObject({ outcome: "dequeued" });
    expect(never.detail).toContain("never entered GitHub's merge queue within 2 polls");
  });

  it("github-queue: reads isInMergeQueue over gh api graphql before the PR's state", () => {
    const { gh, calls } = fakeGh([
      ["pr view", view()],
      ["api graphql", inQueue(true)],
    ]);
    expect(readSnapshot("7", null, gh, "github-queue")).toMatchObject({ ok: true, snapshot: { inQueue: true } });
    // The state is the later read, so a merge between the two reads MERGED.
    expect(calls[0]?.slice(0, 2)).toEqual(["api", "graphql"]);
    expect(calls[0]?.slice(4)).toEqual(["-F", "owner={owner}", "-F", "name={repo}", "-F", "number=7"]);
    expect(calls[1]).toEqual([
      "pr",
      "view",
      "7",
      "--json",
      "state,mergedAt,labels,headRefOid,statusCheckRollup,mergeable,mergeStateStatus",
    ]);

    const named = fakeGh([
      ["pr view", view()],
      ["api graphql", inQueue(false)],
    ]);
    expect(readSnapshot("7", "o/r", named.gh, "github-queue")).toMatchObject({ ok: true, snapshot: { inQueue: false } });
    expect(named.calls[0]?.slice(4)).toEqual(["-F", "owner=o", "-F", "name=r", "-F", "number=7"]);
  });

  it("github-queue: a CI wait does not count a pending auto-merge request as queued; the merge wait does", () => {
    // The request survives a push, so in a CI wait it says nothing about the pushed commit (#423).
    const autoMerge = JSON.stringify({
      data: { repository: { pullRequest: { isInMergeQueue: false, autoMergeRequest: { enabledAt: "2026-12-11T00:00:00Z" } } } },
    });
    const { gh } = fakeGh([
      ["api graphql", autoMerge],
      ["pr view", view()],
    ]);
    expect(readSnapshot("7", null, gh, "github-queue", "ci")).toMatchObject({ ok: true, snapshot: { inQueue: false } });
    expect(readSnapshot("7", null, gh, "github-queue", "merge")).toMatchObject({ ok: true, snapshot: { inQueue: true } });
  });

  it("github-queue: a PR merged between the queue read and the state read is merged, not dequeued", async () => {
    // The queue still had it when asked; by the state read the queue had merged it.
    const { gh } = fakeGh([
      ["api graphql", inQueue(false)],
      ["pr view", view({ state: "MERGED", mergedAt: "2026-11-24T10:00:00Z" })],
    ]);
    const result = await wait(
      options({ mode: "merge", method: "github-queue" }),
      (pr, repo, _gh, method, mode) => readSnapshot(pr, repo, gh, method, mode),
    );
    expect(result).toMatchObject({ outcome: "merged" });
  });

  it("github-queue: a merged or closed PR is judged on its state when the queue read fails", () => {
    for (const state of ["MERGED", "CLOSED"]) {
      const { gh } = fakeGh([
        ["api graphql", new Error("API rate limit exceeded")],
        ["pr view", view({ state })],
      ]);
      expect(readSnapshot("7", null, gh, "github-queue")).toMatchObject({ ok: true, snapshot: { state } });
    }
  });

  it("github-queue: a CI wait reads an unread queue flag as not queued yet, and keeps waiting", () => {
    const { gh } = fakeGh([
      ["api graphql", new Error("HTTP 502: Bad Gateway")],
      ["pr view", view()],
    ]);
    expect(readSnapshot("7", null, gh, "github-queue", "ci")).toMatchObject({ ok: true, snapshot: { inQueue: false } });
    expect(readSnapshot("7", null, gh, "github-queue", "merge")).toMatchObject({
      ok: true,
      snapshot: { queueUnread: "merge queue read: HTTP 502: Bad Gateway" },
    });
  });

  it("github-queue: an unread queue flag is neither judged nor counted, so a queued PR waits to its merge", async () => {
    // GraphQL is rate limited: the state reads over REST, the queue not at all.
    const unread = snapshot({ queueUnread: "merge queue read: API rate limit exceeded" });
    // More unread polls than MAX_CONSECUTIVE_FAILURES or the grace allows.
    const reads = Array.from({ length: MAX_CONSECUTIVE_FAILURES + 3 }, () => unread);
    const result = await wait(
      options({ mode: "merge", method: "github-queue" }),
      sequence([...reads, snapshot({ state: "MERGED", mergedAt: "2026-11-24T10:00:00Z" })]),
    );
    expect(result).toMatchObject({ outcome: "merged", polls: 0 });
  });

  it("github-queue: a failing state read is still a failed read, and enough of them are unreadable", async () => {
    const { gh } = fakeGh([
      ["pr view", new Error("HTTP 502: Bad Gateway")],
      ["api graphql", inQueue(true)],
    ]);
    const result = await wait(
      options({ mode: "merge", method: "github-queue" }),
      (pr, repo, _gh, method) => readSnapshot(pr, repo, gh, method),
    );
    expect(result.outcome).toBe("unreadable");
  });

  it("mergify and no method make only the pr view call", () => {
    for (const method of ["mergify", undefined] as const) {
      const { gh, calls } = fakeGh([["pr view", view()]]);
      expect(readSnapshot("7", null, gh, method)).toMatchObject({ ok: true });
      expect(calls).toHaveLength(1);
    }
  });

  it("direct: merged at once, closed, and still open past the grace a merge that did not land", async () => {
    const merged = await wait(
      options({ mode: "merge", method: "direct" }),
      sequence([snapshot({ state: "MERGED", mergedAt: "2026-11-24T10:00:00Z" })]),
    );
    expect(merged).toMatchObject({ outcome: "merged", polls: 0 });
    expect((await wait(options({ mode: "merge", method: "direct" }), sequence([snapshot({ state: "CLOSED" })]))).outcome).toBe(
      "closed",
    );
    // A stray queued label means nothing without a queue.
    const open = await wait(options({ mode: "merge", method: "direct" }), sequence([snapshot({ labels: ["queued"] })]));
    expect(open).toMatchObject({ outcome: "dequeued", polls: 2 });
    expect(open.detail).toBe("`gh pr merge` did not land within 2 polls; read its output and the PR's merge state");
  });
});

describe("arguments", () => {
  it("takes the required checks from the project config when none are named", () => {
    const previous = process.env.RALPH_REQUIRED_CHECKS;
    process.env.RALPH_REQUIRED_CHECKS = "buildkite/loggd\nVercel\n";
    try {
      expect(parseArgs(["7"])).toMatchObject({ pr: "7", mode: "ci", required: ["buildkite/loggd", "Vercel"] });
      expect(parseArgs(["7", "--required", "only"])).toMatchObject({ required: ["only"] });
    } finally {
      if (previous === undefined) delete process.env.RALPH_REQUIRED_CHECKS;
      else process.env.RALPH_REQUIRED_CHECKS = previous;
    }
  });

  it("takes the merge method from RALPH_MERGE_METHOD, and refuses one it does not know", () => {
    const previous = process.env.RALPH_MERGE_METHOD;
    try {
      process.env.RALPH_MERGE_METHOD = "direct";
      expect(parseArgs(["7"])).toMatchObject({ method: "direct" });
      expect(parseArgs(["7", "--method", "github-queue"])).toMatchObject({ method: "github-queue" });
      process.env.RALPH_MERGE_METHOD = "";
      expect(parseArgs(["7"])).toMatchObject({ method: "mergify" });
      expect(parseArgs(["7", "--method", "bors"])).toMatch(/--method must be one of mergify, github-queue, direct/);
    } finally {
      if (previous === undefined) delete process.env.RALPH_MERGE_METHOD;
      else process.env.RALPH_MERGE_METHOD = previous;
    }
  });

  it("takes how long a required check may stay absent", () => {
    expect(parseArgs(["7"])).not.toHaveProperty("missingPolls");
    expect(parseArgs(["7", "--missing-polls", "3"])).toMatchObject({ missingPolls: 3 });
  });

  it("refuses what it cannot run", () => {
    expect(parseArgs([])).toMatch(/which pull request/);
    expect(parseArgs(["7", "--mode", "later"])).toMatch(/--mode/);
    expect(parseArgs(["7", "--interval", "-1"])).toMatch(/--interval/);
    expect(parseArgs(["7", "8"])).toMatch(/one pull request/);
    expect(parseArgs(["7", "--missing-polls", "nope"])).toMatch(/--missing-polls/);
  });
});

describe("the required list from the base branch (#372)", () => {
  // One scratch repository, one remote-tracking ref per case: never this
  // checkout's own origin/main.
  const root = fileScratchDir("ralph-pr-wait-base-");
  const fixture = JSON.parse(readFileSync(join(__dirname, "..", "fixtures", "loggd", ".ralph", "config.json"), "utf8")) as Record<
    string,
    unknown
  >;
  const git = (...args: string[]): string =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], {
      cwd: root,
      encoding: "utf8",
      env: fixtureGitEnv(),
      stdio: ["ignore", "pipe", "pipe"],
    });
  const configPath = join(root, ".ralph", "config.json");
  const commitAs = (branch: string, config: string | null): void => {
    if (config === null) rmSync(configPath, { force: true });
    else {
      mkdirSync(join(root, ".ralph"), { recursive: true });
      writeFileSync(configPath, config);
    }
    git("add", "-A");
    git("commit", "--allow-empty", "-q", "-m", branch);
    git("update-ref", `refs/remotes/origin/${branch}`, "HEAD");
  };
  // In a hook, not at collection: a git failure here fails this block's
  // tests, not every test in the file.
  beforeAll(() => {
    git("init", "-q");
    commitAs("main", JSON.stringify({ ...fixture, requiredChecks: ["buildkite/software-factory"] }, null, 2));
    commitAs("two", JSON.stringify({ ...fixture, requiredChecks: ["a", "b"] }, null, 2));
    commitAs("bad", "{ \"nope\": ");
    // Valid JSON the strict parse refuses: a key from a newer harness.
    commitAs("newer", JSON.stringify({ ...fixture, aKeyFromANewerHarness: 1 }, null, 2));
    commitAs("none", null);
  });

  const stderr = () => vi.spyOn(console, "error").mockImplementation(() => {});
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("waits on the base's list and says it differs from the startup one", () => {
    const errors = stderr();
    expect(requiredFromBase({ RALPH_BASE_BRANCH: "main", RALPH_REQUIRED_CHECKS: "test" }, root, "pr-wait")).toEqual([
      "buildkite/software-factory",
    ]);
    expect(errors).toHaveBeenCalledTimes(1);
    const line = String(errors.mock.calls[0]![0]);
    expect(line).toMatch(/^pr-wait:/);
    expect(line).toContain("buildkite/software-factory");
    expect(line).toContain("[test]");
  });

  it("says nothing when the names match in another order", () => {
    const errors = stderr();
    expect(requiredFromBase({ RALPH_BASE_BRANCH: "two", RALPH_REQUIRED_CHECKS: "b\na\n" }, root, "pr-wait")).toEqual(["a", "b"]);
    expect(errors).not.toHaveBeenCalled();
  });

  it("keeps the startup list, silently, with no base branch", () => {
    const errors = stderr();
    expect(requiredFromBase({ RALPH_REQUIRED_CHECKS: "test" }, root, "pr-wait")).toEqual(["test"]);
    expect(requiredFromBase({ RALPH_BASE_BRANCH: "  ", RALPH_REQUIRED_CHECKS: "test" }, root, "pr-wait")).toEqual(["test"]);
    expect(errors).not.toHaveBeenCalled();
  });

  it("keeps the startup list, with one line, when the base has no config", () => {
    const errors = stderr();
    expect(requiredFromBase({ RALPH_BASE_BRANCH: "none", RALPH_REQUIRED_CHECKS: "test" }, root, "pr-wait")).toEqual(["test"]);
    expect(errors).toHaveBeenCalledTimes(1);
    expect(String(errors.mock.calls[0]![0])).toMatch(/^pr-wait: .*origin\/none/);
  });

  it("keeps the startup list, with one line, when the base's config is malformed", () => {
    const errors = stderr();
    expect(requiredFromBase({ RALPH_BASE_BRANCH: "bad", RALPH_REQUIRED_CHECKS: "test" }, root, "pr-wait")).toEqual(["test"]);
    expect(errors).toHaveBeenCalledTimes(1);
    expect(String(errors.mock.calls[0]![0])).toMatch(/^pr-wait:/);
  });

  it("keeps the startup list, on one line, when the base's config has a key this harness does not know", () => {
    const errors = stderr();
    expect(requiredFromBase({ RALPH_BASE_BRANCH: "newer", RALPH_REQUIRED_CHECKS: "test" }, root, "pr-wait")).toEqual(["test"]);
    expect(errors).toHaveBeenCalledTimes(1);
    const line = String(errors.mock.calls[0]![0]);
    expect(line).toMatch(/^pr-wait: .*aKeyFromANewerHarness/);
    expect(line).not.toContain("\n");
  });

  it("lets --required win over the base's list", () => {
    stderr();
    const env = { RALPH_BASE_BRANCH: "main", RALPH_REQUIRED_CHECKS: "test" };
    const named = parseArgs(["7", "--required", "name"]) as Options;
    expect(named.requiredGiven).toBe(true);
    expect(resolveRequired(named, env, root)).toEqual(["name"]);
    const unnamed = parseArgs(["7"]) as Options;
    expect(unnamed.requiredGiven).toBeFalsy();
    expect(resolveRequired(unnamed, env, root)).toEqual(["buildkite/software-factory"]);
  });

  it("parses arguments as before with a base branch set: parseArgs reads no git", () => {
    const previous = { base: process.env.RALPH_BASE_BRANCH, checks: process.env.RALPH_REQUIRED_CHECKS };
    process.env.RALPH_BASE_BRANCH = "main";
    process.env.RALPH_REQUIRED_CHECKS = "buildkite/loggd\nVercel\n";
    try {
      expect(parseArgs(["7"])).toMatchObject({ pr: "7", mode: "ci", required: ["buildkite/loggd", "Vercel"] });
      expect(parseArgs(["7", "--required", "only"])).toMatchObject({ required: ["only"], requiredGiven: true });
      expect(parseArgs(["7", "--missing-polls", "3"])).toMatchObject({ missingPolls: 3 });
      expect(parseArgs([])).toMatch(/which pull request/);
    } finally {
      for (const [key, value] of [
        ["RALPH_BASE_BRANCH", previous.base],
        ["RALPH_REQUIRED_CHECKS", previous.checks],
      ] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});
