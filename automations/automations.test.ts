import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  exec,
  listView,
  loopsOf,
  pathsFor,
  readRun,
  readState,
  remove,
  runNow,
  save,
  setEnabled,
  tick,
  timerUnits,
  type Paths,
} from "./automations";
import { subprocessSuite } from "../test-support/test-timeouts";
import { scratchDir } from "../test-support/test-scratch";

subprocessSuite("git and bash, for loop discovery, prechecks and prompt worktrees");

let paths: Paths;
let root: string;
let savedPath: string | undefined;

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

/** A project repo registered as `acme-app`, with one loop worktree `alpha`. */
function project(): { repo: string; loop: string } {
  const repo = join(root, "acme-app");
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "--quiet", "-b", "main");
  writeFileSync(join(repo, "README.md"), "acme\n");
  git(repo, "add", ".");
  git(repo, "-c", "user.email=t@example.org", "-c", "user.name=t", "commit", "--quiet", "-m", "init");
  const loop = join(root, "alpha-loop");
  git(repo, "worktree", "add", "--quiet", "--detach", loop);
  mkdirSync(join(loop, ".ralph", "logs"), { recursive: true });
  writeFileSync(join(loop, ".ralph", "logs", "state.json"), JSON.stringify({ version: 1, owner: { loop: "alpha" } }));
  mkdirSync(join(root, "config", "ralph"), { recursive: true });
  writeFileSync(paths.projects, JSON.stringify([{ id: "acme-app", path: repo, addedAt: "2026-01-01T00:00:00Z", source: "local" }]));
  return { repo, loop };
}

const spec = (overrides: Record<string, unknown> = {}) => ({
  id: null,
  name: "Weekday loop start",
  project: "acme-app",
  action: { kind: "loop", op: "stop", loops: [] },
  schedule: "30 8 * * 1-5",
  timezone: "UTC",
  graceMinutes: 60,
  precheck: null,
  enabled: true,
  ...overrides,
});

beforeEach(() => {
  root = scratchDir("ralph-automations-");
  paths = pathsFor({
    HOME: root,
    XDG_CONFIG_HOME: join(root, "config"),
    XDG_STATE_HOME: join(root, "state"),
    XDG_DATA_HOME: join(root, "data"),
  });
  savedPath = process.env.PATH;
});

afterEach(() => {
  process.env.PATH = savedPath;
});

describe("save", () => {
  it("creates an automation under a slug of its name, and updates it by id", () => {
    project();
    const created = save(paths, spec(), new Date("2026-12-01T00:00:00Z"));
    expect(created.id).toBe("weekday-loop-start");
    const again = save(paths, spec(), new Date("2026-12-01T00:00:00Z"));
    expect(again.id).toBe("weekday-loop-start-2");
    const updated = save(paths, spec({ id: created.id, name: "Renamed" }));
    expect(updated.name).toBe("Renamed");
    expect(updated.createdAt).toBe(created.createdAt);
  });

  it("refuses what it cannot schedule or reach", () => {
    project();
    expect(() => save(paths, spec({ schedule: "0 9 * *" }))).toThrow(/five/);
    expect(() => save(paths, spec({ project: "nope" }))).toThrow(/no registered project/);
    expect(() => save(paths, spec({ timezone: "Mars/Olympus" }))).toThrow(/timezone/);
    expect(() => save(paths, spec({ project: null, action: { kind: "loop", op: "stop", loops: ["alpha"] } }))).toThrow(
      /needs one project/,
    );
    expect(() => save(paths, spec({ action: { kind: "prompt", prompt: " ", runner: "claude" } }))).toThrow(/prompt/);
  });

  it("removes an automation and keeps its runs", () => {
    project();
    const created = save(paths, spec());
    const run = runNow(paths, created.id);
    remove(paths, created.id);
    expect(listView(paths, new Date(), () => false).automations).toEqual([]);
    expect(readRun(paths, run.id)?.automationName).toBe("Weekday loop start");
  });
});

describe("tick", () => {
  it("starts a slot within its grace once, and only once", () => {
    project();
    const created = save(paths, spec(), new Date("2026-12-07T08:00:00Z"));
    const first = tick(paths, new Date("2026-12-07T08:31:00Z"), () => true);
    expect(first.started.map((run) => run.number)).toEqual([1]);
    expect(first.started[0]!.id).toMatch(new RegExp(`^${created.id}-1-[0-9a-f]{6}$`));
    expect(first.started[0]!.scheduledFor).toBe("2026-12-07T08:30:00.000Z");
    expect(tick(paths, new Date("2026-12-07T08:32:00Z"), () => true).started).toEqual([]);
    expect(readState(paths).lastTickAt).toBe("2026-12-07T08:32:00.000Z");
  });

  it("records one missed run for slots past the grace, not a backlog", () => {
    project();
    save(paths, spec({ schedule: "0 * * * *", graceMinutes: 15 }), new Date("2026-12-07T00:00:00Z"));
    const outcome = tick(paths, new Date("2026-12-07T05:30:00Z"), () => true);
    expect(outcome.started).toEqual([]);
    expect(outcome.missed).toHaveLength(1);
    expect(outcome.missed[0]!.scheduledFor).toBe("2026-12-07T05:00:00.000Z");
    expect(outcome.missed[0]!.summary).toMatch(/4 earlier slots/);
  });

  it("leaves a paused automation alone, and resuming does not replay what it slept through", () => {
    project();
    const created = save(paths, spec({ schedule: "0 * * * *" }), new Date("2026-12-07T00:00:00Z"));
    setEnabled(paths, created.id, false);
    expect(tick(paths, new Date("2026-12-07T03:10:00Z"), () => true).started).toEqual([]);
    setEnabled(paths, created.id, true, new Date("2026-12-07T03:10:00Z"));
    const after = tick(paths, new Date("2026-12-07T03:20:00Z"), () => true);
    expect(after.started).toEqual([]);
    expect(after.missed).toEqual([]);
    expect(tick(paths, new Date("2026-12-07T04:00:30Z"), () => true).started).toHaveLength(1);
  });

  it("never starts a second run while the last one is still going", () => {
    project();
    save(paths, spec({ schedule: "*/30 * * * *" }), new Date("2026-12-07T08:00:00Z"));
    const [running] = tick(paths, new Date("2026-12-07T08:30:10Z"), () => true).started;
    // Its exec picked it up and is still alive.
    const file = join(paths.runs, `${running!.id}.json`);
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), pid: process.pid }));
    const next = tick(paths, new Date("2026-12-07T09:00:10Z"), () => true);
    expect(next.started).toEqual([]);
    expect(next.missed[0]!.status).toBe("skipped");
  });

  it("does not replay what a paused automation slept through when a save resumes it", () => {
    project();
    const created = save(paths, spec({ schedule: "0 * * * *" }), new Date("2026-12-07T00:00:00Z"));
    setEnabled(paths, created.id, false);
    save(paths, spec({ id: created.id, schedule: "0 * * * *", enabled: true }), new Date("2026-12-07T03:10:00Z"));
    const after = tick(paths, new Date("2026-12-07T03:20:00Z"), () => true);
    expect([...after.started, ...after.missed]).toEqual([]);
  });

  it("never reuses a run id when an automation is deleted and created again", () => {
    project();
    const first = save(paths, spec());
    const old = runNow(paths, first.id);
    remove(paths, first.id);
    const again = save(paths, spec());
    expect(again.id).toBe(first.id);
    const fresh = runNow(paths, again.id);
    expect(fresh.id).not.toBe(old.id);
    expect(fresh.number).toBe(2);
  });

  it("fails a running run whose process is gone", () => {
    project();
    const created = save(paths, spec());
    const run = runNow(paths, created.id, new Date("2026-12-07T08:00:00Z"));
    const outcome = tick(paths, new Date("2026-12-07T08:05:00Z"), () => false);
    expect(outcome.reaped.map((entry) => entry.id)).toEqual([run.id]);
    expect(readRun(paths, run.id)?.status).toBe("failed");
  });
});

describe("exec: loop actions", () => {
  it("finds a project's loops by the record each worktree carries", () => {
    const { repo, loop } = project();
    expect(loopsOf(repo)).toEqual([{ name: "alpha", path: loop }]);
  });

  it("sends a stop to every loop's inbox", () => {
    const { loop } = project();
    const created = save(paths, spec());
    const run = exec(paths, runNow(paths, created.id).id);
    expect(run?.status).toBe("done");
    expect(run?.summary).toBe("acme-app: stop sent to 1 loop");
    const inbox = join(loop, ".ralph", "control", "inbox");
    const [file] = readdirSync(inbox).filter((name) => name.endsWith(".json"));
    const command = JSON.parse(readFileSync(join(inbox, file!), "utf8"));
    expect(command).toMatchObject({ command: "stop", loop: "alpha", stop: "completed", via: "automation" });
  });

  it("fails a run that names a loop the project does not have", () => {
    project();
    const created = save(paths, spec({ action: { kind: "loop", op: "pause", loops: ["ghost"] } }));
    expect(exec(paths, runNow(paths, created.id).id)?.status).toBe("failed");
  });

  it("puts the project to sleep through the marker loops read", () => {
    const { repo } = project();
    const created = save(paths, spec({ action: { kind: "loop", op: "sleep", loops: [] } }));
    expect(exec(paths, runNow(paths, created.id).id)?.status).toBe("done");
    const marker = JSON.parse(readFileSync(join(repo, ".git", "ralph-sleep.json"), "utf8"));
    expect(marker.by).toBe("automation");
  });

  it("asks an all-projects precheck in each project, and acts only where it said yes", () => {
    const { loop } = project();
    const other = join(root, "acme-docs");
    mkdirSync(other, { recursive: true });
    git(other, "init", "--quiet", "-b", "main");
    const registry = JSON.parse(readFileSync(paths.projects, "utf8"));
    writeFileSync(paths.projects, JSON.stringify([...registry, { id: "acme-docs", path: other }]));
    // Only acme-app has a loop record, so only its checkout passes this check.
    const created = save(
      paths,
      spec({ project: null, precheck: { command: "git worktree list | grep -q alpha-loop", timeoutSeconds: 10 } }),
    );
    const run = exec(paths, runNow(paths, created.id).id);
    expect(run?.status).toBe("done");
    expect(run?.summary).toBe("acme-app: stop sent to 1 loop");
    expect(existsSync(join(loop, ".ralph", "control", "inbox"))).toBe(true);
  });

  it("skips the run when the precheck says no", () => {
    const { loop } = project();
    const created = save(paths, spec({ precheck: { command: "echo nothing to do; exit 1", timeoutSeconds: 10 } }));
    const run = exec(paths, runNow(paths, created.id).id);
    expect(run?.status).toBe("skipped");
    expect(run?.summary).toBe("skipped: nothing to do");
    expect(existsSync(join(loop, ".ralph", "control", "inbox"))).toBe(false);
  });
});

describe("exec: prompts", () => {
  /** A `claude` on PATH that answers with `script`, so no real agent runs. */
  function fakeClaude(script: string): void {
    const bin = join(root, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "claude"), `#!/usr/bin/env bash\n${script}\n`);
    chmodSync(join(bin, "claude"), 0o755);
    process.env.PATH = `${bin}:${savedPath ?? ""}`;
  }

  const promptSpec = (keepWorkspace = false) =>
    spec({ action: { kind: "prompt", prompt: "audit the deps", runner: "claude", base: null, keepWorkspace } });

  it("runs the agent in a fresh worktree and removes it when the agent left it clean", () => {
    project();
    fakeClaude('cat > /dev/null; echo "no risky changes"');
    const created = save(paths, promptSpec());
    const run = exec(paths, runNow(paths, created.id).id);
    expect(run?.status).toBe("done");
    expect(run?.summary).toBe("acme-app: no risky changes");
    expect(run?.workspaces).toHaveLength(1);
    expect(run?.workspaces[0]!.removed).toBe(true);
    expect(existsSync(run!.workspaces[0]!.path)).toBe(false);
    expect(readFileSync(run!.logPath, "utf8")).toContain("no risky changes");
  });

  it("keeps a worktree the agent left work in, and fails on a non-zero exit", () => {
    project();
    fakeClaude('echo draft > NOTES.md; echo "out of budget" >&2; exit 3');
    const created = save(paths, promptSpec());
    const run = exec(paths, runNow(paths, created.id).id);
    expect(run?.status).toBe("failed");
    expect(run?.summary).toBe("acme-app: out of budget");
    expect(run?.workspaces[0]!.removed).toBe(false);
    expect(existsSync(join(run!.workspaces[0]!.path, "NOTES.md"))).toBe(true);
  });
});

describe("listView", () => {
  it("shows the next slot, the last run and the timer", () => {
    project();
    const created = save(paths, spec(), new Date("2026-12-04T09:00:00Z"));
    runNow(paths, created.id);
    const view = listView(paths, new Date("2026-12-04T09:00:00Z"), () => false);
    expect(view.automations[0]!.nextRunAt).toBe("2026-12-07T08:30:00.000Z");
    expect(view.automations[0]!.lastRun?.number).toBe(1);
    expect(view.automations[0]!.lastRun).not.toHaveProperty("automation");
    expect(view.timer.active).toBe(false);
    expect(view.timer.installCommand).toMatch(/automations\/automations\.ts install-timer$/);
  });
});

describe("timerUnits", () => {
  it("lets a tick's detached runs outlive the tick", () => {
    const units = timerUnits("/usr/bin/bun", "/opt/ralph/automations.ts", "/usr/bin");
    expect(units.service).toContain("ExecStart=/usr/bin/bun /opt/ralph/automations.ts tick");
    expect(units.service).toContain("KillMode=process");
    expect(units.timer).toContain("Persistent=true");
  });
});
