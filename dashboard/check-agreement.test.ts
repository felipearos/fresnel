// @vitest-environment node
/**
 * The dashboard's four readers of a pull request's checks agree (#609): the
 * backlog's PR state, the roster and setup banners, the setup counts and the
 * PR tab each summarise in their own words, but over one reading per check. A merge
 * queue's leftover rule is the one exception: listed as failed, not counted.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

import { pullState } from "./adapter";
import { rollUpChecks } from "./agents-adapter";
import type { PrChecksState, PullCheckResult, PullState, SetupPrChecks } from "./contracts";
import { parsePrChecks } from "./onboarding-adapter";
import { checkOf, narrowPullDetail } from "./pull-detail-adapter";
import { checksLine, tallyChecks } from "./ui/pull-detail-model";

const run = (name: string, status: string, conclusion: string) => ({ __typename: "CheckRun", name, status, conclusion });

const PASSING = run("typecheck", "COMPLETED", "SUCCESS");

interface Row {
  label: string;
  check: Record<string, unknown>;
  state: PullState;
  banner: PrChecksState;
  counts: SetupPrChecks;
  result: PullCheckResult;
}

const FAILED = { state: "failing", banner: "failing", counts: { total: 2, passed: 1, failed: 1, pending: 0 }, result: "fail" } as const;
const PENDING = { state: "testing", banner: "pending", counts: { total: 2, passed: 1, failed: 0, pending: 1 }, result: "pending" } as const;
const PASSED = { state: "green", banner: "passing", counts: { total: 2, passed: 2, failed: 0, pending: 0 } } as const;

/** What each reader says of one passing check plus this one. */
const TABLE: Row[] = [
  { label: "cancelled", check: run("test", "COMPLETED", "CANCELLED"), ...FAILED },
  { label: "stale", check: run("test", "COMPLETED", "STALE"), ...FAILED },
  { label: "neutral", check: run("test", "COMPLETED", "NEUTRAL"), ...PASSED, result: "neutral" },
  { label: "skipped", check: run("test", "COMPLETED", "SKIPPED"), ...PASSED, result: "skipped" },
  { label: "running", check: run("test", "IN_PROGRESS", ""), ...PENDING },
  { label: "unknown-conclusion", check: run("test", "COMPLETED", "SOMETHING_NEW"), ...PENDING },
];

describe("the four readers agree on a check", () => {
  it.each(TABLE)("reads a $label check beside a passing one the same way everywhere", ({ check, state, banner, counts, result }) => {
    const rollup = [PASSING, check];
    expect(pullState(rollup)).toBe(state);
    expect(rollUpChecks(rollup)).toBe(banner);
    expect(parsePrChecks(JSON.stringify({ statusCheckRollup: rollup }))).toEqual(counts);
    expect(checkOf(check)?.result).toBe(result);
  });

  it("never draws a PR tab with a failed check under a standing that is not failing", () => {
    const failedStatus = { __typename: "StatusContext", context: "buildkite/acme", state: "FAILURE" };
    const drawnFailed = [...TABLE.map((row) => row.check), failedStatus].filter((check) => {
      const view = narrowPullDetail(
        { number: 7, state: "OPEN", statusCheckRollup: [PASSING, check] },
        { timeline: [], threads: [], problems: { timeline: null, threads: null }, readAt: "2026-12-01T12:00:00Z" },
      )!;
      expect(view.checks).toHaveLength(2);
      const failed = view.checks.some((drawn) => drawn.result === "fail");
      expect(view.state === "failing", JSON.stringify(check)).toBe(failed);
      return failed;
    });
    // Cancelled, stale and the failed status: the rule above was put to the test.
    expect(drawnFailed).toHaveLength(3);
  });
});

describe("a leftover Mergify queue rule beside the readers", () => {
  const queue = run("Mergify Merge Queue", "IN_PROGRESS", "");
  const rule = (conclusion: string) => run("Rule: queue a settled green PR (queue)", "COMPLETED", conclusion);

  it.each(["FAILURE", "CANCELLED"])("keeps a PR back in the queue from reading red when the rule is %s", (conclusion) => {
    const rollup = [PASSING, queue, rule(conclusion)];
    expect(pullState(rollup)).toBe("queued");
    expect(rollUpChecks(rollup)).toBe("pending");
    expect(parsePrChecks(JSON.stringify({ statusCheckRollup: rollup }))).toEqual({ total: 3, passed: 2, failed: 0, pending: 1 });
  });

  it.each([
    ["a CI check", run("test", "COMPLETED", "FAILURE")],
    ["the merge queue's own check", run("Mergify Merge Queue", "COMPLETED", "FAILURE")],
  ])("still reads red when %s failed, with or without the rule", (_label, failed) => {
    for (const rollup of [[PASSING, failed], [PASSING, failed, rule("FAILURE")]]) {
      expect(pullState(rollup)).toBe("failing");
      expect(rollUpChecks(rollup)).toBe("failing");
      expect(parsePrChecks(JSON.stringify({ statusCheckRollup: rollup }))?.failed).toBeGreaterThan(0);
    }
  });

  it("still reads red in the queue when a CI check failed beside the rule, and counts that one", () => {
    const rollup = [PASSING, queue, run("test", "COMPLETED", "FAILURE"), rule("FAILURE")];
    expect(pullState(rollup)).toBe("failing");
    expect(rollUpChecks(rollup)).toBe("failing");
    expect(parsePrChecks(JSON.stringify({ statusCheckRollup: rollup }))?.failed).toBe(1);
    expect(tallyChecks(rollup.flatMap((check) => checkOf(check) ?? [])).fail).toBe(1);
  });

  it.each(["FAILURE", "CANCELLED"])("never lets a PR the queue gave back read as fine when the rule is %s", (conclusion) => {
    // As Mergify leaves a dequeued PR: its own check neutral, CI green on the head.
    const rollup = [PASSING, run("Mergify Merge Queue", "COMPLETED", "NEUTRAL"), rule(conclusion)];
    expect(pullState(rollup)).toBe("failing");
    expect(rollUpChecks(rollup)).toBe("failing");
    expect(parsePrChecks(JSON.stringify({ statusCheckRollup: rollup }))?.failed).toBe(1);
  });

  it("is still listed on the PR tab, with its own result", () => {
    const view = narrowPullDetail(
      { number: 7, state: "OPEN", statusCheckRollup: [PASSING, queue, rule("FAILURE")] },
      { timeline: [], threads: [], problems: { timeline: null, threads: null }, readAt: "2026-12-01T12:00:00Z" },
    )!;
    expect(view.state).toBe("queued");
    expect(view.checks.map((check) => [check.name, check.result])).toContainEqual(["Rule: queue a settled green PR (queue)", "fail"]);
    expect(checksLine(tallyChecks(view.checks))).toBe("1 running, 1 passed, 1 skipped");
  });
});

describe("only check-reading.ts lists the failed conclusions", () => {
  const SKIPPED_DIRS = new Set(["node_modules", "dist"]);
  const sourcesIn = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return SKIPPED_DIRS.has(entry.name) ? [] : sourcesIn(path);
      return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [relative(__dirname, path)] : [];
    });
  const sources = sourcesIn(__dirname);

  it("walks the four readers", () => {
    expect(sources).toEqual(
      expect.arrayContaining(["adapter.ts", "agents-adapter.ts", "onboarding-adapter.ts", "pull-detail-adapter.ts", "remote/wake.ts"]),
    );
  });

  it("finds no other source naming one, so no page can grow a list of its own", () => {
    // Quoted, or as an object's key; and in REST's lowercase, for the words that mean nothing else here.
    const named =
      /(?:(["'`])(?:FAILURE|CANCELLED|TIMED_OUT|ACTION_REQUIRED|STARTUP_FAILURE|STALE|timed_out|action_required|startup_failure)\1|\b(?:FAILURE|CANCELLED|TIMED_OUT|ACTION_REQUIRED|STARTUP_FAILURE|STALE)(?=\s*:))/g;
    const hits = sources
      .filter((file) => file !== "check-reading.ts")
      .flatMap((file) => [...readFileSync(join(__dirname, file), "utf8").matchAll(named)].map((match) => `${file}: ${match[0].replace(/["'`]/g, "")}`));
    // The one allowed: a Supabase channel's subscribe status, no check conclusion.
    expect([...new Set(hits)]).toEqual(["remote/wake.ts: TIMED_OUT"]);
  });
});
