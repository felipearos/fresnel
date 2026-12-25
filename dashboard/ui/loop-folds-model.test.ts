// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { DoctorCheckStatus, DoctorPluginView, DoctorView, LoopSupervisorView } from "../contracts";
import {
  activitySummary,
  controlSummary,
  costSummary,
  issuesSummary,
  LOOP_FOLDS,
  loopFoldMemory,
  pluginsSummary,
  repositoriesSummary,
  stripCounters,
  type PluginsRead,
  type StripFacts,
} from "./loop-folds-model";
import { shownCounters } from "./summary-strip-model";

describe("the cost's line", () => {
  it.each([
    [{ costUsd: 134.83, tasks: 3 }, { summary: "$134.83 in all logs, 3 tasks" }],
    [{ costUsd: 1.5, tasks: 1 }, { summary: "$1.50 in all logs, 1 task" }],
    ["reading" as const, { summary: "Reading…" }],
    ["failed" as const, { summary: "Could not be read", tone: "warn" }],
  ])("%j", (read, expected) => {
    expect(costSummary(read)).toEqual(expected);
  });
});

describe("the folds", () => {
  it("stand in the page's order", () => {
    expect(LOOP_FOLDS.map(({ id, title }) => `${id}: ${title}`)).toEqual([
      "activity: Activity",
      "issues: Issues",
      "repositories: Repositories",
      "plugins: Plugins",
      "notifications: Notifications",
      "raw-log: Raw log",
      "cost: Cost",
      "runs: Runs",
      "control: Control history",
      "run: Run",
    ]);
  });

  it("are remembered per project and loop", () => {
    expect(loopFoldMemory("acme", "ralph", "raw-log")).toBe("acme-loop-ralph-raw-log");
  });
});

describe("activitySummary", () => {
  it.each([
    [2, 3, "2 steps, 3 agents"],
    [1, 1, "1 step, 1 agent"],
    [0, 0, "0 steps, 0 agents"],
  ])("%i and %i: %s", (steps, agents, summary) => {
    expect(activitySummary(steps, agents)).toEqual({ summary });
  });
});

describe("issuesSummary", () => {
  it.each([
    [[], "None yet"],
    [["merged", "blocked", "merged", "merged"], "4"],
    [["active", "merged", "merged", "merged"], "4, 1 active"],
  ] as const)("%j: %s", (states, summary) => {
    expect(issuesSummary(states.map((state) => ({ state })))).toEqual({ summary });
  });
});

describe("repositoriesSummary", () => {
  const at = (repo: string, over: Partial<LoopSupervisorView> = {}): LoopSupervisorView => ({
    repo, worktree: `/ws/acme/${repo}/ralph-loop`, supervisor: "alive", loopStatus: "running", run: `run-${repo}`, stopReason: null, ...over,
  });
  const none = (repo: string) => at(repo, { worktree: null, supervisor: "none", loopStatus: "unknown", run: null });
  const failed = (repo: string) => at(repo, { supervisor: "dead", loopStatus: "failed" });
  const down = (repo: string) => at(repo, { supervisor: "dead", loopStatus: "completed" });
  const unseen = (repo: string) => at(repo, { supervisor: "unknown" });

  it.each([
    ["one without a checkout", [at("api"), none("docs")], "docs: no checkout", "warn", false],
    ["states apart, each said once", [none("docs"), failed("api"), none("web"), at("ops")], "docs and web: no checkout, api: failed", "bad", false],
    ["all wrong, one with a checkout", [failed("api"), none("docs")], "api: failed, docs: no checkout", "bad", true],
    ["all unseen", [unseen("api"), unseen("web")], "api and web: cannot be seen", "warn", true],
    ["no checkout anywhere", [none("api"), none("web")], "api and web: no checkout", "warn", false],
    ["one that Start brings back", [down("api"), none("docs")], "docs: no checkout", "warn", false],
    ["nothing wrong", [at("api"), down("docs"), at("web")], "api and web: waiting for a ticket, docs: not running", undefined, false],
  ] as const)("%s", (_, supervisors, summary, tone, startsOpen) => {
    expect(repositoriesSummary({ repo: "api", stage: "gate", claims: [], supervisors: [...supervisors] })).toEqual({ summary, tone, startsOpen });
  });

  it("says nothing in a project of one repository", () => {
    expect(repositoriesSummary({ stage: "gate", claims: [] })).toEqual({ summary: "", startsOpen: false });
  });
});

describe("pluginsSummary", () => {
  const plugin = (statuses: DoctorCheckStatus[], problem: string | null = null): DoctorPluginView => ({
    plugin: "slack", title: "Slack", problem,
    checks: statuses.map((status, index) => ({ id: `check-${index}`, label: "Token", status, detail: "", repairs: [] })),
  });
  const view = (plugins: DoctorPluginView[], problem: string | null = null): DoctorView => ({ loop: "ralph", plugins, steps: [], stopped: null, history: [], problem });
  const good = plugin(["pass", "skipped"]);
  const bad = plugin(["pass", "fail", "fail"]);
  const silent = plugin([], "did not answer");
  const ask = { kind: "ask", placeholder: "Checking the slack plugin…" } as const;
  const unnamed = { kind: "ask", placeholder: null } as const;

  const cases: [string, Partial<PluginsRead>, ReturnType<typeof pluginsSummary>][] = [
    ["hidden", { presence: { kind: "hidden" }, view: view([bad]) }, null],
    ["remote", { presence: { kind: "remote", plugins: "slack" } }, { summary: "slack: checked on the local dashboard", toFix: 0 }],
    ["failed with no view", { failed: true }, { summary: "Could not be checked", tone: "warn", toFix: 0 }],
    ["failed with no plugin named", { presence: unnamed, failed: true }, { summary: "Could not be checked", tone: "warn", toFix: 0 }],
    ["checking", { checking: true }, { summary: "Checking…", toFix: 0 }],
    ["checking with no plugin named", { presence: unnamed, checking: true }, null],
    ["not asked", {}, null],
    ["an unread view", { view: view([], "no doctor") }, { summary: "Could not be read", tone: "warn", toFix: 0 }],
    ["no plugins", { view: view([]) }, null],
    ["all need a fix", { view: view([bad, silent, bad]) }, { summary: "3 of 3 need a fix", tone: "warn", toFix: 3 }],
    ["one needs a fix", { view: view([good, bad, good]) }, { summary: "1 of 3 needs a fix", tone: "warn", toFix: 1 }],
    ["one did not answer", { view: view([good, silent]) }, { summary: "1 of 2 needs a fix", tone: "warn", toFix: 1 }],
    ["all passed", { view: view([good, good, good]) }, { summary: "All 3 passed", toFix: 0 }],
    ["the only one passed", { view: view([good]) }, { summary: "Passed", toFix: 0 }],
    ["a later request failed", { view: view([good, bad]), failed: true }, { summary: "1 of 2 needs a fix", tone: "warn", toFix: 1 }],
    ["checking again", { view: view([good]), checking: true }, { summary: "Passed", toFix: 0 }],
  ];
  it.each(cases)("%s", (_, read, expected) => {
    expect(pluginsSummary({ presence: ask, view: null, failed: false, checking: false, ...read })).toEqual(expected);
  });
});

describe("controlSummary", () => {
  it("says the last command, or what the section holds", () => {
    expect(controlSummary({ command: "pause", outcome: "applied" }, "5m ago")).toEqual({ summary: "last: pause applied, 5m ago" });
    expect(controlSummary(null, "")).toEqual({ summary: "commands, stops and repairs" });
  });
});

describe("stripCounters", () => {
  const nothing: StripFacts = { missing: 0, pluginsToFix: 0, contextPercent: null, last7d: null, ticketCost: null, iteration: null };
  const said = (facts: Partial<StripFacts>) =>
    shownCounters(stripCounters({ ...nothing, ...facts })).map(({ count, value, label, tone, fold }) => `${value === undefined ? `${count} ${label}` : `${label} ${value}`} > ${fold}${tone ? ` (${tone})` : ""}`);

  it("stand in order, each with its section", () => {
    expect(said({ missing: 1, pluginsToFix: 3, contextPercent: 45.4, last7d: 12.3, ticketCost: 1.2, iteration: { index: 3, max: 10 } })).toEqual([
      "1 no checkout > repositories (warn)",
      "3 plugins to fix > plugins (warn)",
      "Context 45% > run",
      "Last 7 days $12.30 > cost",
      "This ticket $1.20 > cost",
      "Iteration 3/10 > run",
    ]);
  });

  it("count nothing for what is not known", () => {
    expect(stripCounters(nothing).map(({ count }) => count)).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it.each([
    [{ pluginsToFix: 1 }, ["1 plugin to fix > plugins (warn)"]],
    [{ contextPercent: 0.4 }, []],
    [{ contextPercent: 0.5 }, ["Context 1% > run"]],
    [{ last7d: 0, ticketCost: 0 }, []],
    [{ ticketCost: 0.0001 }, ["This ticket <$0.001 > cost"]],
    [{ iteration: { index: 3, max: null } }, ["Iteration 3 > run"]],
    [{ iteration: { index: 1, max: null } }, ["Iteration 1 > run"]],
    [{ iteration: { index: 1, max: 10 } }, ["Iteration 1/10 > run"]],
  ])("%j", (facts, expected) => {
    expect(said(facts)).toEqual(expected);
  });
});
