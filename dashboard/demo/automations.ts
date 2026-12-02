/**
 * The demo's automations: a believable week of the machine's schedule, so the
 * Automations page has something to show in the browser-only demo. Fixed
 * facts laid out relative to the demo clock, never a simulation: the demo
 * runs no timer, and every write to `/api/automations*` is refused with
 * `NotInDemo`.
 *
 * Shaped like the harness's `automations.ts list --json`, over the demo's own
 * project ids (the first two stand in for the operator's main projects).
 */
import type { AutomationRunView, AutomationView, AutomationsView } from "../contracts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const TIMEZONE = "America/Santiago";

type Fixture = Omit<AutomationView, "createdAt" | "updatedAt" | "nextRunAt" | "lastRun"> & {
  /** Hours from now to its next slot; null while paused. */
  nextInHours: number | null;
};

/** One past run: how long ago (hours) it ran, how it ended, and what it said. */
type PastRun = [automationId: string, agoHours: number, status: AutomationRunView["status"], summary: string, kept?: boolean];

export function demoAutomations(projectIds: readonly string[], nowMs: number): AutomationsView {
  const main = projectIds[0] ?? "tiny-cli";
  const second = projectIds[1] ?? main;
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
  ];
  const past: PastRun[] = [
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
    .map(([automationId, agoHours, status, summary, kept]) => {
      const fixture = byId.get(automationId)!;
      const number = (counters.get(automationId) ?? 0) + 1;
      counters.set(automationId, number);
      const at = nowMs - agoHours * HOUR;
      const ran = status !== "missed" && status !== "skipped";
      const prompt = fixture.action.kind === "prompt";
      const id = `${automationId}-${number}`;
      return {
        id,
        automationId,
        automationName: fixture.name,
        number,
        trigger: "schedule",
        status,
        scheduledFor: new Date(at).toISOString(),
        startedAt: status === "missed" ? null : new Date(at + 4_000).toISOString(),
        endedAt: status === "missed" ? null : new Date(at + (ran && prompt ? 14 * 60_000 : 6_000)).toISOString(),
        summary,
        workspaces:
          ran && prompt
            ? [
                {
                  project: fixture.project ?? main,
                  path: `~/.local/share/ralph/automations/${fixture.project ?? main}/${id}`,
                  removed: kept !== true,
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
