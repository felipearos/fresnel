// @vitest-environment node
/**
 * The adoption read end to end, without a subprocess (#287): the harness's
 * `unattendedLoops`, the `unattended --json` CLI's answer built from it, the
 * gate's `readUnattended` parsing that answer, and `assess` deciding what a
 * resumed adoption does. Each half is pinned on its own elsewhere; this pins
 * the combination, where an empty list that meant "cannot name anybody" once
 * read as "every loop is back" and handed a dead loop's pull request home.
 */
import { describe, expect, it } from "vitest";

import {
  unattendedAnswer,
  unattendedLoops,
  type Clock,
  type LoopReport,
  type LoopState,
} from "../loop/loop-state";
import { readUnattended, type Unattended } from "./adoption";
import { assess, type OperatorPr, type Rules } from "./gate";

const NOW = Date.parse("2026-10-07T12:00:00.000Z");
const THRESHOLD = 30 * 60 * 1000;
const clock: Clock = {
  nowMs: NOW,
  loopStaleAfterMs: 60 * 60 * 1000,
  worktreeStaleAfterMs: 7 * 24 * 60 * 60 * 1000,
};
const minutesAgo = (n: number): string => new Date(NOW - n * 60_000).toISOString();

const state = (over: Partial<LoopState> = {}): LoopState => ({
  version: 1,
  run: "rafa-run-20261007T100000-4242",
  owner: { loop: "rafa", pid: 4242, host: "desktop" },
  worktree: "/home/acme/project-rafa",
  branch: "rafa/12-x",
  stage: "iteration",
  iteration: { index: 3, max: 50 },
  heartbeat: minutesAgo(2),
  lastEvent: { name: "iteration-start", at: minutesAgo(2) },
  stopReason: null,
  ...over,
});

const loopReport = (over: Partial<LoopReport> = {}): LoopReport => ({
  worktree: "/home/acme/project-rafa",
  worktreeStatus: "live",
  loopStatus: "failed",
  branch: "rafa/12-x",
  state: state(),
  stateProblem: null,
  lastStep: null,
  lastActivity: null,
  timelineExists: false,
  supervisor: "dead",
  registryEntry: {
    path: "/home/acme/project-rafa",
    head: "abc1234",
    branch: "rafa/12-x",
    detached: false,
    bare: false,
    lockedReason: null,
    prunableReason: null,
  },
  ...over,
});

/** Rafa, failed an hour ago with its supervisor gone: down past the threshold. */
const rafaDown = loopReport({
  state: state({
    heartbeat: minutesAgo(60),
    lastEvent: { name: "iteration-end", at: minutesAgo(60) },
    stopReason: { kind: "failed", why: "no-sigil", at: minutesAgo(60) },
  }),
});

/** Rafa running, its record fresh: attended. */
const rafaBack = loopReport({ supervisor: "alive", loopStatus: "running", state: state() });

/** A supervisor that has started but not yet written its first record. */
const starting = loopReport({
  worktree: "/home/acme/project",
  branch: "main",
  supervisor: "alive",
  loopStatus: "running",
  state: null,
  stateProblem: "missing",
});

const RULES: Rules = {
  loop: "medi",
  loops: ["ralph", "rafa", "medi"],
  medics: ["medi"],
  branches: ["acme-operator/*"],
  quietMinutes: 15,
  maxPushes: 3,
  requiredChecks: ["buildkite/project"],
  rescues: false,
};

const HEAD = "a".repeat(40);
const OLD = minutesAgo(60);

/** Rafa's red pull request, already adopted by this medic (`medi-wip`). */
const adoptedPr: OperatorPr = {
  number: 2197,
  isDraft: false,
  headRefName: "rafa/12-x",
  headRefOid: HEAD,
  mergeStateStatus: "CLEAN",
  labels: [{ name: "medi-wip" }],
  statusCheckRollup: [
    { __typename: "StatusContext", context: "buildkite/project", state: "FAILURE", targetUrl: null },
  ],
  commits: [{ oid: HEAD, committedDate: OLD, messageBody: "work" }],
};

/** The reports, through the CLI's answer, into the gate's read. */
const readThroughCli = (reports: LoopReport[]): Unattended | null => {
  const answer = unattendedAnswer(unattendedLoops(reports, clock, THRESHOLD), true);
  return readUnattended(() => answer);
};

describe("the adoption read, from loop reports to the gate's verdict", () => {
  it("does not hand an adopted pull request back while a starting loop keeps the unattended read from naming anybody", () => {
    const read = readThroughCli([rafaDown, starting]);
    expect(read).toBeNull();
    const verdict = assess(adoptedPr, RULES, NOW, read);
    expect(verdict).toMatchObject({ kind: "case", resumed: true, handback: false });
    expect(verdict.kind === "case" ? verdict.reason : "").not.toMatch(/^handback/);

    // Without the starting loop the read names rafa, and the claim stays.
    const known = readThroughCli([rafaDown]);
    expect(known?.has("rafa")).toBe(true);
    const kept = assess(adoptedPr, RULES, NOW, known);
    expect(kept).toMatchObject({ kind: "case", resumed: true, handback: false });
    expect(kept.kind === "case" ? kept.reason : "").not.toMatch(/^handback/);

    // With rafa attended the read is known and empty: rafa is back, so the
    // claim goes home. The combination, not either half, decides.
    const back = readThroughCli([rafaBack]);
    expect(back?.size).toBe(0);
    expect(assess(adoptedPr, RULES, NOW, back)).toMatchObject({
      kind: "case",
      reason: "handback: rafa is back",
      handback: true,
    });
  });
});
