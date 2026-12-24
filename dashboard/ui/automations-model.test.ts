// @vitest-environment node
/**
 * The Automations page's decisions. `.tsx` has no tests, so the cron
 * presets, the sentences, the filters, the counts and the dialog's spec are
 * pinned here.
 */
import { describe, expect, it } from "vitest";

import type { AutomationRunView, AutomationView } from "../contracts";
import {
  actionLabel,
  clockOf,
  cronOf,
  describeSchedule,
  draftOf,
  emptyDraft,
  filterAutomations,
  filterRuns,
  groupAutomations,
  isMoreOptionsProblem,
  lastRunLabel,
  moreOptionsSummary,
  nextRunLabel,
  relativeTime,
  runStats,
  scheduleFormOf,
  scopeFilterOf,
  scopeFilterValue,
  specOf,
  TEMPLATES,
  type AutomationDraft,
  workspaceLabel,
  repositoryChoices,
} from "./automations-model";

const NOW = Date.parse("2026-12-02T12:00:00.000Z");
const HOUR = 3_600_000;
const iso = (offsetHours: number): string => new Date(NOW + offsetHours * HOUR).toISOString();

const automation = (fields: Partial<AutomationView> = {}): AutomationView => ({
  id: "a1",
  name: "Weekday loop start",
  project: "acme-shop",
  action: { kind: "loop", op: "start", loops: [] },
  schedule: "30 8 * * 1-5",
  timezone: "America/Santiago",
  graceMinutes: 240,
  precheck: null,
  enabled: true,
  createdAt: iso(-100),
  updatedAt: iso(-10),
  nextRunAt: iso(3),
  lastRun: null,
  ...fields,
});

const run = (fields: Partial<AutomationRunView> = {}): AutomationRunView => ({
  id: "r1",
  automationId: "a1",
  automationName: "Weekday loop start",
  number: 1,
  trigger: "schedule",
  status: "done",
  scheduledFor: iso(-2),
  startedAt: iso(-2),
  endedAt: iso(-2),
  summary: "Started 3 loops",
  workspaces: [],
  logPath: "/tmp/r1.log",
  ...fields,
});

describe("schedules", () => {
  it.each([
    ["15 * * * *", "hourly", "Hourly at :15"],
    ["0 * * * *", "hourly", "Every hour"],
    ["0 9 * * *", "daily", "Daily at 9:00 AM"],
    ["30 8 * * 1-5", "weekdays", "Weekdays at 8:30 AM"],
    ["0 18 * * 0", "weekly", "Sundays at 6:00 PM"],
    ["0 18 * * 7", "weekly", "Sundays at 6:00 PM"],
    ["0 0 * * 1", "weekly", "Mondays at 12:00 AM"],
    ["*/5 * * * *", "custom", "Cron */5 * * * *"],
    ["0 9 1 * *", "custom", "Cron 0 9 1 * *"],
    ["0 9 * * 1,3", "custom", "Cron 0 9 * * 1,3"],
  ])("reads %s as %s: %s", (cron, preset, sentence) => {
    expect(scheduleFormOf(cron).preset).toBe(preset);
    expect(describeSchedule(cron)).toBe(sentence);
  });

  it("writes back the cron line it read, for every preset", () => {
    for (const cron of ["15 * * * *", "0 9 * * *", "30 8 * * 1-5", "0 18 * * 0", "*/5 * * * *"]) {
      expect(cronOf(scheduleFormOf(cron))).toBe(cron);
    }
  });

  it("normalises the spacing of a custom line", () => {
    expect(cronOf(scheduleFormOf("  */5   *  * * * "))).toBe("*/5 * * * *");
  });

  it("formats a twelve-hour clock", () => {
    expect(clockOf(0, 5)).toBe("12:05 AM");
    expect(clockOf(12, 0)).toBe("12:00 PM");
    expect(clockOf(23, 59)).toBe("11:59 PM");
  });
});

describe("labels", () => {
  it("names a loop action, its loops, and a prompt's runner", () => {
    expect(actionLabel({ kind: "loop", op: "start", loops: [] })).toBe("Start loops");
    expect(actionLabel({ kind: "loop", op: "stop", loops: ["rafa", "remo"] })).toBe("Stop loops · rafa, remo");
    expect(actionLabel({ kind: "loop", op: "sleep", loops: ["rafa"] })).toBe("Sleep project");
    expect(actionLabel({ kind: "prompt", prompt: "/x", runner: "codex", base: null, keepWorkspace: false })).toBe("Prompt · Codex");
  });

  it("says when a time is, coarsely", () => {
    expect(relativeTime(iso(3), NOW)).toBe("in 3h");
    expect(relativeTime(iso(-48), NOW)).toBe("2d ago");
    expect(relativeTime(iso(-0.25), NOW)).toBe("15m ago");
    expect(relativeTime(new Date(NOW - 5_000).toISOString(), NOW)).toBe("just now");
    expect(relativeTime(null, NOW)).toBe("—");
    expect(relativeTime("not a date", NOW)).toBe("—");
  });

  it("shows Paused before any next run, and the last run's ending", () => {
    expect(nextRunLabel(automation({ enabled: false }), NOW)).toBe("Paused");
    expect(nextRunLabel(automation({ nextRunAt: null }), NOW)).toBe("Not scheduled");
    expect(nextRunLabel(automation(), NOW)).toBe("in 3h");
    expect(lastRunLabel(null, NOW)).toBe("Never");
    expect(lastRunLabel(run({ status: "failed", endedAt: iso(-24) }), NOW)).toBe("Failed 1d ago");
    expect(lastRunLabel(run({ status: "missed", startedAt: null, endedAt: null, scheduledFor: iso(-5) }), NOW)).toBe("Missed 5h ago");
  });

  it("says whether a prompt run's worktree was kept", () => {
    expect(workspaceLabel(run())).toBe("—");
    expect(workspaceLabel(run({ workspaces: [{ project: "a", path: "/w", removed: true }] }))).toBe("Removed");
    expect(
      workspaceLabel(run({ workspaces: [{ project: "a", path: "/w", removed: true }, { project: "b", path: "/v", removed: false }] })),
    ).toBe("Kept");
  });
});

describe("lists", () => {
  const list = [
    automation({ id: "shop", name: "Shop start", project: "acme-shop" }),
    automation({ id: "blog", name: "Blog review", project: "acme-blog", action: { kind: "prompt", prompt: "find flaky tests", runner: "claude", base: null, keepWorkspace: false } }),
    automation({ id: "all", name: "Weekend sleep", project: null, action: { kind: "loop", op: "sleep", loops: [] } }),
  ];

  it("shows a project's own automations and the factory-wide ones", () => {
    expect(filterAutomations(list, scopeFilterOf("project:acme-shop"), "").map((a) => a.id)).toEqual(["shop", "all"]);
    expect(filterAutomations(list, scopeFilterOf("global"), "").map((a) => a.id)).toEqual(["all"]);
    expect(filterAutomations(list, scopeFilterOf("every"), "").map((a) => a.id)).toEqual(["shop", "blog", "all"]);
  });

  it("round-trips a filter through its select value", () => {
    for (const value of ["every", "global", "project:acme-shop"]) expect(scopeFilterValue(scopeFilterOf(value))).toBe(value);
  });

  it("searches the name, the project, the action and the prompt", () => {
    expect(filterAutomations(list, { kind: "every" }, "FLAKY").map((a) => a.id)).toEqual(["blog"]);
    expect(filterAutomations(list, { kind: "every" }, "all projects").map((a) => a.id)).toEqual(["all"]);
    expect(filterAutomations(list, { kind: "every" }, "sleep project").map((a) => a.id)).toEqual(["all"]);
  });

  it("keeps a run of a deleted automation under every scope, and filters the rest by theirs", () => {
    const runs = [run({ id: "1", automationId: "shop" }), run({ id: "2", automationId: "blog" }), run({ id: "3", automationId: "gone" })];
    expect(filterRuns(runs, list, { kind: "project", project: "acme-shop" }, "").map((r) => r.id)).toEqual(["1", "3"]);
  });

  it("groups Active before Paused, soonest first", () => {
    const groups = groupAutomations([
      automation({ id: "late", nextRunAt: iso(10) }),
      automation({ id: "off", enabled: false, nextRunAt: null }),
      automation({ id: "soon", nextRunAt: iso(1) }),
    ]);
    expect(groups.map((group) => [group.title, group.automations.map((a) => a.id)])).toEqual([
      ["Active", ["soon", "late"]],
      ["Paused", ["off"]],
    ]);
    expect(groupAutomations([])).toEqual([]);
  });

  it("counts done and failed runs in the last day and week", () => {
    const stats = runStats(
      [
        run({ status: "done", endedAt: iso(-2) }),
        run({ status: "failed", endedAt: iso(-30) }),
        run({ status: "done", endedAt: iso(-100) }),
        run({ status: "done", endedAt: iso(-24 * 8) }),
        run({ status: "skipped", endedAt: iso(-1) }),
        run({ status: "missed", endedAt: null, scheduledFor: iso(-1) }),
      ],
      NOW,
    );
    expect(stats).toEqual({ done24h: 1, failed24h: 0, done7d: 2, failed7d: 1 });
  });
});

describe("the dialog's spec", () => {
  it("refuses an unnamed prompt with no prompt, and a cron line with the wrong fields", () => {
    const draft = { ...emptyDraft(null), schedule: { ...emptyDraft(null).schedule, preset: "custom" as const, cron: "* * *" } };
    const result = specOf(draft);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problems).toHaveLength(3);
  });

  it("builds a loop spec, dropping loops for sleep and wake", () => {
    const draft = { ...emptyDraft("acme-shop"), name: " Nightly ", kind: "loop" as const, op: "sleep" as const, loops: ["rafa"] };
    const result = specOf(draft);
    expect(result).toEqual({
      ok: true,
      spec: {
        id: null,
        name: "Nightly",
        project: "acme-shop",
        action: { kind: "loop", op: "sleep", loops: [] },
        schedule: "0 9 * * 1-5",
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        graceMinutes: 720,
        precheck: null,
        enabled: true,
      },
    });
  });

  it("builds a prompt spec with a precheck and a null default branch", () => {
    const draft = { ...emptyDraft(null), name: "Audit", prompt: " /audit ", precheck: " true ", precheckTimeoutSeconds: 30 };
    const result = specOf(draft);
    expect(result.ok && result.spec.action).toEqual({ kind: "prompt", prompt: "/audit", runner: "claude", base: null, keepWorkspace: false });
    expect(result.ok && result.spec.precheck).toEqual({ command: "true", timeoutSeconds: 30 });
  });

  it("opens an automation as the draft that saves it back unchanged", () => {
    const saved = automation({
      precheck: { command: "test -f go", timeoutSeconds: 300 },
      action: { kind: "prompt", prompt: "/improve", runner: "codex", base: "develop", keepWorkspace: true },
    });
    const result = specOf(draftOf(saved));
    const { createdAt: _c, updatedAt: _u, nextRunAt: _n, lastRun: _l, ...rest } = saved;
    expect(result).toEqual({ ok: true, spec: rest });
  });

  it("keeps the repository an automation runs in through an edit, and none without a project", () => {
    const draft: AutomationDraft = { ...emptyDraft("acme-shop"), name: "Audit", prompt: "audit", repo: "web" };
    const repoIn = (over: Partial<AutomationDraft>) => {
      const result = specOf({ ...draft, ...over });
      if (!result.ok || result.spec.action.kind !== "prompt") throw new Error("no prompt spec");
      return result.spec.action;
    };
    expect(repoIn({}).repo).toBe("web");
    expect(repoIn({ project: null })).not.toHaveProperty("repo");
    expect(repoIn({ repo: null })).not.toHaveProperty("repo");
  });

  it("offers a repository only where there is one to pick, and never hides the one a prompt names (#928)", () => {
    const repos = [{ key: "api", home: true }, { key: "web", home: false }];
    expect(repositoryChoices(repos, null)).toEqual({ keys: ["api", "web"], home: "api", value: "api" });
    expect(repositoryChoices(repos, "web")).toEqual({ keys: ["api", "web"], home: "api", value: "web" });
    // One repository, named or not, and a project not read yet: nothing to pick.
    expect(repositoryChoices([{ key: null, home: true }], null)).toBeNull();
    expect(repositoryChoices([{ key: "api", home: true }], null)).toBeNull();
    expect(repositoryChoices(null, null)).toBeNull();
    // One that has left the project, or a list that did not load, still shows.
    expect(repositoryChoices(repos, "gone")).toEqual({ keys: ["api", "web", "gone"], home: "api", value: "gone" });
    expect(repositoryChoices(null, "web")).toEqual({ keys: ["web"], home: null, value: "web" });
  });

  it("gives every template a valid spec that keeps the draft's project", () => {
    for (const template of TEMPLATES) {
      const result = specOf(template.apply(emptyDraft("acme-shop")));
      expect(result.ok, template.id).toBe(true);
      if (result.ok) expect(result.spec.project).toBe("acme-shop");
    }
    expect(new Set(TEMPLATES.map((template) => template.id)).size).toBe(TEMPLATES.length);
  });
});

describe("the phone's More options (#1046)", () => {
  const summary = (fields: Partial<AutomationDraft>): string =>
    moreOptionsSummary({ ...emptyDraft("acme-shop"), timezone: "America/Santiago", graceMinutes: 240, ...fields });

  it("sums up the folded fields in one line", () => {
    expect(summary({})).toBe("America/Santiago · 4 hours grace · no precheck");
    expect(summary({ graceMinutes: 90 })).toBe("America/Santiago · 90 minutes grace · no precheck");
    expect(summary({ timezone: "  " })).toBe("no timezone · 4 hours grace · no precheck");
    expect(summary({ precheck: "true", precheckTimeoutSeconds: 60 })).toBe("America/Santiago · 4 hours grace · precheck, 1 min");
    expect(summary({ precheck: "true", precheckTimeoutSeconds: 45 })).toBe("America/Santiago · 4 hours grace · precheck, 45 sec");
    expect(summary({ precheck: "  " })).toBe("America/Santiago · 4 hours grace · no precheck");
  });

  it("names a prompt's worktree only where it is not the default, and never a loop action's", () => {
    const worktree = { base: " develop ", keepWorkspace: true };
    expect(summary({ kind: "prompt", ...worktree })).toBe("America/Santiago · 4 hours grace · no precheck · from develop · worktree kept");
    expect(summary({ kind: "prompt", base: " " })).toBe("America/Santiago · 4 hours grace · no precheck");
    expect(summary({ kind: "loop", ...worktree })).toBe("America/Santiago · 4 hours grace · no precheck");
  });

  it("knows the dialog's own problem with a timezone, and no other of its problems", () => {
    const blank = specOf({ ...emptyDraft(null), timezone: "", schedule: { ...emptyDraft(null).schedule, preset: "custom", cron: "x" } });
    if (blank.ok) throw new Error("a blank draft gave a spec");
    expect(blank.problems.filter(isMoreOptionsProblem)).toEqual(["Name a timezone, such as Europe/Lisbon."]);
    expect(blank.problems).toHaveLength(4);
  });

  it.each([
    // automations/automations.ts
    "'Mars/Base' is not a timezone",
    "graceMinutes must be a whole number of minutes up to a week",
    "action.base must be a branch name",
    "precheck must be an object or null",
    "precheck.timeoutSeconds must be a whole number from 1 to 600",
    "the precheck is required",
    "the precheck is longer than 2000 characters",
    // dashboard/automations-group.ts
    "'timezone' is required",
    "'timezone' is 65 characters; keep it under 64",
    "'timezone' must be one line",
    "'graceMinutes' must be a whole number from 0 to 10080",
    "'base' is required",
    "'base' is 201 characters; keep it under 200",
    "'base' must be one line",
    "'action.base' must be a branch name",
    "'action.keepWorkspace' must be true or false",
    "'precheck' must be a JSON object",
    "'command' is required",
    "'command' is 2001 characters; keep it under 2000",
    "'precheck.timeoutSeconds' must be a whole number from 1 to 600",
  ])("opens for %s", (message) => {
    expect(isMoreOptionsProblem(message)).toBe(true);
    // As the CLI prints it on stderr, which is what the route answers.
    expect(isMoreOptionsProblem(`automations: ${message}`)).toBe(true);
  });

  it.each([
    "no registered project is called 'timezone'",
    "no registered project is called 'x' is not a timezone'",
    "no automation is called 'precheck'",
    "project 'precheck' has no repository 'base'",
    "action.repo must be a repository of the project",
    "action.loops must be a list of loop names",
    "the prompt is longer than 20000 characters",
    "the minute field 'timezone' is not a number, range, list or step",
    "'timezone' has 1 fields; a schedule takes five (minute hour day month weekday)",
    "'name' is required",
    "'schedule' must be one line",
    "'project' is 201 characters; keep it under 200",
    "'action.runner' must be one of claude, codex",
    "",
  ])("stays shut for %s", (message) => {
    expect(isMoreOptionsProblem(message)).toBe(false);
    expect(isMoreOptionsProblem(`automations: ${message}`)).toBe(false);
  });
});
