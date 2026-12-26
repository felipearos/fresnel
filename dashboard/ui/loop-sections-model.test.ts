// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { ActorStage, ActorState, ActorView, DoctorCheckStatus, DoctorPluginView, ModelSpendView, PresenceView } from "../contracts";
import { liveDifferences, modelFields, pluginLine, runningFirst } from "./loop-sections-model";

describe("liveDifferences", () => {
  type Entry = Parameters<typeof liveDifferences>[0];
  const live = (over: Partial<PresenceView> = {}): PresenceView => ({
    loop: "ralph",
    run: "run-1",
    status: "running",
    supervisor: "alive",
    issue: 4101,
    branch: "ralph/4101-fix",
    iteration: { index: 4, max: 10 },
    observedAt: "2026-12-25T10:00:00Z",
    issues: [],
    actors: [],
    recent: [],
    failureReason: null,
    step: null,
    phase: { index: 1, total: 5, label: "Implement" },
    warning: null,
    ...over,
  });
  const entry = (presence: PresenceView | null, over: Partial<Entry> = {}): Entry => ({
    loopStatus: "running",
    supervisor: "alive",
    run: "run-1",
    iteration: { index: 4, max: 10 },
    issue: 4101,
    branch: "ralph/4101-fix",
    presence,
    ...over,
  });

  it("is null with no live reading", () => {
    expect(liveDifferences(entry(null))).toBeNull();
  });

  it("is empty when the reading agrees, an iteration in another object too", () => {
    const agreeing = entry(live());
    expect(agreeing.iteration).not.toBe(agreeing.presence?.iteration);
    expect(liveDifferences(agreeing)).toEqual([]);
  });

  const cases: [string, Partial<PresenceView>, string, string][] = [
    ["Status", { status: "idle" }, "idle", "running"],
    ["Supervisor", { supervisor: "dead" }, "dead", "alive"],
    ["Run", { run: "run-2" }, "run-2", "run-1"],
    ["Iteration", { iteration: { index: 5, max: 10 } }, "5 of 10", "4 of 10"],
    ["Issue", { issue: 4102 }, "#4102", "#4101"],
    ["Branch", { branch: "main" }, "main", "ralph/4101-fix"],
  ];
  it.each(cases)("%s alone", (label, over, said, record) => {
    expect(liveDifferences(entry(live(over)))).toEqual([{ label, live: said, record }]);
  });

  it("says two at once in the page's order", () => {
    expect(liveDifferences(entry(live({ branch: "main", status: "idle" })))?.map(({ label }) => label)).toEqual(["Status", "Branch"]);
  });

  it("says an iteration with no max by its index", () => {
    expect(liveDifferences(entry(live({ iteration: { index: 4, max: null } })))).toEqual([{ label: "Iteration", live: "4", record: "4 of 10" }]);
    expect(liveDifferences(entry(live({ iteration: { index: 4, max: null } }), { iteration: { index: 4, max: null } }))).toEqual([]);
  });

  it("keeps a null on either side", () => {
    expect(liveDifferences(entry(live({ issue: null, iteration: null }), { run: null }))).toEqual([
      { label: "Run", live: "run-1", record: null },
      { label: "Iteration", live: null, record: "4 of 10" },
      { label: "Issue", live: null, record: "#4101" },
    ]);
  });
});

describe("runningFirst", () => {
  const actor = (stage: ActorStage, state: ActorState): ActorView => ({
    stage, state, invocation: null, runner: null, model: null, startedAt: null, endedAt: null, lastAction: null, activityAt: null,
  });

  it("puts the running ones first, keeps the order otherwise and leaves its argument alone", () => {
    const actors = [actor("orchestrator", "completed"), actor("executor", "running"), actor("mapper", "failed"), actor("review.spec", "running")];
    const before = [...actors];
    expect(runningFirst(actors).map(({ stage }) => stage)).toEqual(["executor", "review.spec", "orchestrator", "mapper"]);
    expect(actors).toEqual(before);
  });
});

describe("pluginLine", () => {
  const checks = (statuses: DoctorCheckStatus[]): DoctorPluginView["checks"] =>
    statuses.map((status, index) => ({ id: `check-${index}`, label: "Token", status, detail: "", repairs: [] }));

  const cases: [string, DoctorCheckStatus[], string | null, ReturnType<typeof pluginLine>][] = [
    ["a problem", [], "timed out", { text: "The doctor did not answer", tone: "warn" }],
    ["one failed", ["pass", "fail", "skipped"], null, { text: "1 check failed", tone: "bad" }],
    ["three failed", ["fail", "fail", "fail"], null, { text: "3 checks failed", tone: "bad" }],
    ["all passed", ["pass", "pass"], null, { text: "Every check passed", tone: "good" }],
    ["one skipped", ["pass", "skipped"], null, { text: "1 check not made", tone: "warn" }],
    ["two skipped", ["skipped", "pass", "skipped"], null, { text: "2 checks not made", tone: "warn" }],
    ["no checks", [], null, { text: "No checks", tone: "good" }],
  ];
  it.each(cases)("%s", (_, statuses, problem, expected) => {
    expect(pluginLine({ problem, checks: checks(statuses) })).toEqual(expected);
  });
});

describe("modelFields", () => {
  const model = (costUsd: number | null): ModelSpendView => ({
    model: "model-a", costUsd, tokens: { input: 950, output: 1_200, cacheRead: 48_000_000, cacheWrite: 0 },
  });

  it("gives the cost and every token count", () => {
    expect(modelFields(model(12.3))).toEqual([
      { label: "Reported cost", value: "$12.30" },
      { label: "Input", value: "950" },
      { label: "Output", value: "1.2k" },
      { label: "Cache read", value: "48M" },
      { label: "Cache write", value: "0" },
    ]);
  });

  it("says a cost that was not reported, and shows a zero one", () => {
    expect(modelFields(model(null))[0]).toEqual({ label: "Reported cost", value: "not reported: this harness gives tokens but no cost" });
    expect(modelFields(model(0))[0]).toEqual({ label: "Reported cost", value: "$0.000" });
  });
});
