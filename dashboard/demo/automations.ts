/**
 * The demo's automations: a believable schedule and its last ten days or so of
 * runs, in every status a run can have, so the Automations page has something
 * to show in the browser-only demo. Fixed facts laid out relative to the demo
 * clock, never a simulation: the demo runs no timer, and every write to `/api/automations*` is refused with
 * `NotInDemo`.
 *
 * Shaped like the harness's `automations.ts list --json`, over the demo's own
 * project ids (the first three stand in for the operator's main projects).
 */
import { SHOWCASE_ID } from "./page-context";
import type { AutomationRunView, AutomationView, AutomationsView } from "../contracts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const TIMEZONE = "America/Santiago";

type Fixture = Omit<AutomationView, "createdAt" | "updatedAt" | "nextRunAt" | "lastRun"> & {
  /** Hours from now to its next slot; null while paused. */
  nextInHours: number | null;
};

/** One run: how long ago (hours) it was due, how it ended (or that it is still running), what it said, and who started it. */
type PastRun = [automationId: string, agoHours: number, status: AutomationRunView["status"], summary: string, kept?: boolean, trigger?: AutomationRunView["trigger"]];

export function demoAutomations(projectIds: readonly string[], nowMs: number): AutomationsView {
  const main = projectIds[0] ?? "tiny-cli";
  const second = projectIds[1] ?? main;
  const third = projectIds[2] ?? second;
  const several = projectIds.find((id) => id === SHOWCASE_ID);
  const fixtures: Fixture[] = [
    {
      id: "weekday-start",
      name: "Weekday loop start",
      project: main,
      action: { kind: "loop", op: "start", loops: [] },
      schedule: "30 8 * * 1-5",
      timezone: TIMEZONE,
      graceMinutes: 240,
      precheck: null,
      enabled: true,
      nextInHours: 15,
    },
    {
      id: "nightly-stop",
      name: "Nightly loop stop",
      project: main,
      action: { kind: "loop", op: "stop", loops: [] },
      schedule: "0 22 * * 1-5",
      timezone: TIMEZONE,
      graceMinutes: 60,
      precheck: null,
      enabled: true,
      nextInHours: 4.5,
    },
    {
      id: "weekend-sleep",
      name: "Weekend sleep",
      project: null,
      action: { kind: "loop", op: "sleep", loops: [] },
      schedule: "0 23 * * 5",
      timezone: TIMEZONE,
      graceMinutes: 720,
      precheck: null,
      enabled: true,
      nextInHours: 53,
    },
    {
      id: "architecture-review",
      name: "Weekly architecture review",
      project: main,
      action: { kind: "prompt", prompt: "/improve-codebase-architecture", runner: "claude", base: null, keepWorkspace: true },
      schedule: "0 18 * * 0",
      timezone: TIMEZONE,
      graceMinutes: 720,
      precheck: null,
      enabled: true,
      nextInHours: 76,
    },
    {
      id: "change-review",
      name: "Daily change review",
      project: second,
      action: {
        kind: "prompt",
        prompt:
          "Review the work merged in the last 24 hours. Call out correctness bugs, UX regressions and missing test coverage, most severe first, with file:line references. Change no code.",
        runner: "claude",
        base: null,
        keepWorkspace: false,
      },
      schedule: "0 9 * * *",
      timezone: TIMEZONE,
      graceMinutes: 240,
      precheck: { command: "git log --since=24.hours --oneline origin/main | grep -q .", timeoutSeconds: 60 },
      enabled: true,
      nextInHours: 15.5,
    },
    {
      id: "dependency-audit",
      name: "Weekly dependency audit",
      project: null,
      action: {
        kind: "prompt",
        prompt: "Run the dependency audit and summarise risky upgrades and known advisories. Open no PR.",
        runner: "codex",
        base: null,
        keepWorkspace: false,
      },
      schedule: "0 9 * * 1",
      timezone: TIMEZONE,
      graceMinutes: 720,
      precheck: null,
      enabled: false,
      nextInHours: null,
    },
    {
      id: "flake-hunt",
      name: "Nightly flake hunt",
      project: third,
      action: {
        kind: "prompt",
        prompt: "Run the end-to-end suite five times against main and list every test that passed and failed on the same commit. File nothing.",
        runner: "codex",
        base: "main",
        keepWorkspace: false,
      },
      schedule: "30 2 * * *",
      timezone: "UTC",
      graceMinutes: 120,
      precheck: { command: "test -f playwright.config.ts", timeoutSeconds: 10 },
      enabled: true,
      nextInHours: 23.4,
    },
    {
      id: "deploy-pause",
      name: "Pause two coders for the deploy window",
      project: third,
      action: { kind: "loop", op: "pause", loops: ["ada", "bo"] },
      schedule: "0 13 * * 2",
      timezone: TIMEZONE,
      graceMinutes: 30,
      precheck: null,
      enabled: true,
      nextInHours: 148,
    },
    {
      id: "deploy-resume",
      name: "Resume them after the deploy window",
      project: third,
      action: { kind: "loop", op: "resume", loops: ["ada", "bo"] },
      schedule: "0 14 * * 2",
      timezone: TIMEZONE,
      graceMinutes: 30,
      precheck: null,
      enabled: true,
      nextInHours: 149,
    },
    {
      id: "monday-wake",
      name: "Monday wake",
      project: null,
      action: { kind: "loop", op: "wake", loops: [] },
      schedule: "0 7 * * 1",
      timezone: TIMEZONE,
      graceMinutes: 180,
      precheck: null,
      enabled: true,
      nextInHours: 85,
    },
    {
      // Added and never run: no last run, a schedule in another timezone, a repository of its project's, and the one prompt too long for a phone's six lines.
      id: "release-notes",
      name: "Draft the release notes",
      project: several ?? second,
      action: {
        kind: "prompt",
        prompt:
          "Draft release notes from the PRs merged since the last tag, grouped by area, in plain language.\n\nFor each area:\n- say what a user can do now that they could not before\n- name what changed under their hands, and what they have to do about it\n- leave out refactors, tests and tooling\n\nEnd with the known problems, each with the issue that tracks it. Write to RELEASE-NOTES.md and open no PR.",
        runner: "claude",
        base: "release",
        keepWorkspace: true,
        ...(several !== undefined && { repo: "web" }),
      },
      schedule: "0 16 * * 4",
      timezone: "Europe/Madrid",
      graceMinutes: 60,
      precheck: null,
      enabled: false,
      nextInHours: null,
    },
  ];
  const past: PastRun[] = [
    // Still running: started by hand a few minutes ago, its worktree in use.
    ["change-review", 0.1, "running", "Reviewing 6 merged pull requests", false, "manual"],
    ["flake-hunt", 0.6, "running", "Run 3 of 5 against main"],
    ["flake-hunt", 24.6, "done", "2 tests passed and failed on one commit: the 10 000-row import, the palette shortcut"],
    ["flake-hunt", 48.6, "failed", "codex exited 1: the browsers were not installed in the workspace"],
    ["flake-hunt", 72.6, "skipped", "Precheck exited 1: no playwright.config.ts on main"],
    ["deploy-pause", 20, "done", "Paused 2 loops at their next boundary", false, "manual"],
    ["deploy-pause", 188, "failed", "ada's control inbox could not be written: paused 1 of 2 loops"],
    ["deploy-resume", 19, "done", "Resumed 2 loops"],
    ["deploy-resume", 187, "done", "Resumed 1 loop; ada was not held"],
    // The one whose last run was missed.
    ["monday-wake", 83, "missed", "The host was off at 07:00 and the 3 h grace had passed"],
    ["monday-wake", 251, "done", `Woke ${projectIds.length} projects`],
    ["architecture-review", 2, "failed", "claude exited 1: the weekly usage limit is spent", true, "manual"],
    ["nightly-stop", 19.5, "done", "Asked 3 loops to stop at their next boundary"],
    ["change-review", 9, "done", "2 findings: a missing null check in the cart total, no test for the empty basket", false],
    ["weekday-start", 9.5, "done", "Started 3 loops"],
    ["weekday-start", 33.5, "done", "Started 3 loops; 1 was already running"],
    ["change-review", 33, "skipped", "Precheck exited 1: nothing merged in the last 24 hours"],
    ["nightly-stop", 43.5, "done", "Asked 3 loops to stop at their next boundary"],
    ["architecture-review", 92, "done", "Proposed 4 deepening opportunities; report kept in the worktree", true],
    ["weekend-sleep", 116, "done", `Put ${projectIds.length} projects to sleep`],
    ["dependency-audit", 200, "failed", "codex exited 2: its usage limit is spent until Monday 12:00"],
    ["weekday-start", 210, "missed", "The host was off at 08:30 and the 4 h grace had passed"],
  ];
  const byId = new Map(fixtures.map((fixture) => [fixture.id, fixture]));
  const counters = new Map<string, number>();
  // Numbered oldest first, as the CLI numbers them, then listed newest first.
  const runs: AutomationRunView[] = [...past]
    .sort((a, b) => b[1] - a[1])
    .map(([automationId, agoHours, status, summary, kept, trigger]) => {
      const fixture = byId.get(automationId)!;
      const number = (counters.get(automationId) ?? 0) + 1;
      counters.set(automationId, number);
      const at = nowMs - agoHours * HOUR;
      const ran = status !== "missed" && status !== "skipped";
      const running = status === "running";
      const prompt = fixture.action.kind === "prompt";
      const id = `${automationId}-${number}`;
      return {
        id,
        automationId,
        automationName: fixture.name,
        number,
        trigger: trigger ?? "schedule",
        status,
        scheduledFor: new Date(at).toISOString(),
        startedAt: status === "missed" ? null : new Date(at + 4_000).toISOString(),
        endedAt: status === "missed" || running ? null : new Date(at + (ran && prompt ? 14 * 60_000 : 6_000)).toISOString(),
        summary,
        workspaces:
          ran && prompt
            ? [
                {
                  project: fixture.project ?? main,
                  path: `~/.local/share/ralph/automations/${fixture.project ?? main}/${id}`,
                  // A run still going is still in its workspace.
                  removed: kept !== true && !running,
                },
              ]
            : [],
        logPath: `~/.local/state/ralph/automations/runs/${id}.log`,
      } satisfies AutomationRunView;
    })
    .reverse();
  const automations: AutomationView[] = fixtures.map(({ nextInHours, ...fixture }) => ({
    ...fixture,
    createdAt: new Date(nowMs - 30 * DAY).toISOString(),
    updatedAt: new Date(nowMs - 3 * DAY).toISOString(),
    nextRunAt: nextInHours === null ? null : new Date(nowMs + nextInHours * HOUR).toISOString(),
    lastRun: runs.find((run) => run.automationId === fixture.id) ?? null,
  }));
  return {
    automations,
    runs,
    timer: { active: true, lastTickAt: new Date(nowMs - 40_000).toISOString(), installCommand: "bun automations.ts install-timer" },
    problem: null,
  };
}
