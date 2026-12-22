import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  exec,
  listView,
  loopsOf,
  pathsFor,
  readRun,
  readState,
  Refusal,
  remove,
  runNow,
  save,
  setEnabled,
  tick,
  timerUnits,
  worktreeState,
  type Paths,
} from "./automations";
import { RALPH_HOME } from "../loop/paths";
import { subprocessSuite } from "../test-support/test-timeouts";
import { scratchDir } from "../test-support/test-scratch";

subprocessSuite("git, bash and the automations CLI, for loop discovery, prechecks, prompt worktrees and refusals");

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

/** The real CLI, on the scratch HOME alone: the host's own store and timer are out of its reach. */
function cli(args: string[], input = "") {
  return spawnSync("bun", [join(RALPH_HOME, "automations", "automations.ts"), ...args], {
    encoding: "utf8",
    input,
    env: {
      PATH: savedPath,
      HOME: root,
      XDG_CONFIG_HOME: join(root, "config"),
      XDG_STATE_HOME: join(root, "state"),
      XDG_DATA_HOME: join(root, "data"),
    } as unknown as NodeJS.ProcessEnv,
  });
}

describe("definitions it cannot read", () => {
  const stored = (id: string, extra: Record<string, unknown> = {}) => ({
    ...spec({ name: id }),
    id,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...extra,
  });
  const first = stored("first", { colour: "teal" });
  const broken = stored("broken", { name: "Broken grace", graceMinutes: 999_999, colour: "red" });
  const last = stored("last");
  const REASON = "graceMinutes must be a whole number of minutes up to a week";

  function store(value: unknown): void {
    writeFileSync(paths.config, typeof value === "string" ? value : JSON.stringify(value));
  }
  const entries = (): Record<string, unknown>[] => JSON.parse(readFileSync(paths.config, "utf8")).automations;

  beforeEach(() => {
    project();
    store({ version: 1, note: "by hand", automations: [first, broken, last] });
  });

  it.each<[string, () => unknown, string[]]>([
    ["a create", () => save(paths, spec({ name: "New one" })), ["first", "broken", "last", "new-one"]],
    ["an update", () => save(paths, spec({ id: "last", name: "Renamed" })), ["first", "broken", "last"]],
    ["a disable", () => setEnabled(paths, "last", false), ["first", "broken", "last"]],
    ["a remove", () => remove(paths, "last"), ["first", "broken"]],
  ])("%s leaves every other record as it was, in its place", (_what, edit, ids) => {
    edit();
    const after = entries();
    expect(after.map((entry) => entry.id)).toEqual(ids);
    expect(after[0]).toEqual(first);
    expect(after[1]).toEqual(broken);
    expect(JSON.parse(readFileSync(paths.config, "utf8")).note).toBe("by hand");
  });

  it("an enable leaves the unread record, and the edited one's unknown fields, as they were", () => {
    store({ version: 1, automations: [{ ...first, enabled: false }, broken, last] });
    setEnabled(paths, "first", true, new Date("2026-12-02T00:00:00Z"));
    expect(entries()).toEqual([{ ...first, updatedAt: "2026-12-02T00:00:00.000Z" }, broken, last]);
  });

  it("refuses an edit or a run of an unread record with its reason", () => {
    const before = readFileSync(paths.config, "utf8");
    for (const edit of [
      () => save(paths, spec({ id: "broken" })),
      () => setEnabled(paths, "broken", false),
      () => remove(paths, "broken"),
      () => runNow(paths, "broken"),
    ]) {
      expect(edit).toThrow(Refusal);
      expect(edit).toThrow(REASON);
    }
    expect(readFileSync(paths.config, "utf8")).toBe(before);
  });

  it("edits the readable record when an unread one has the same id, and keeps the unread one", () => {
    const twin = { ...broken, id: "last" };
    store({ version: 1, automations: [twin, last] });
    setEnabled(paths, "last", false);
    expect(entries()[0]).toEqual(twin);
    expect(entries()[1]!.enabled).toBe(false);
    remove(paths, "last");
    expect(entries()).toEqual([twin]);
  });

  it("never gives a new automation an unread record's id", () => {
    expect(save(paths, spec({ name: "Broken" })).id).toBe("broken-2");
  });

  it("names each unread record and its reason in list and tick", () => {
    store({ version: 1, automations: [broken, 7, { name: "Nameless id" }] });
    const records = [
      { id: "broken", name: "Broken grace", reason: REASON },
      { id: null, name: null, reason: "it is not an object" },
      { id: null, name: "Nameless id", reason: "it has no id" },
    ];
    const json = cli(["list", "--json"]);
    expect(JSON.parse(json.stdout).unread).toEqual({ file: paths.config, problem: null, records });
    expect(tick(paths).unread).toEqual({ file: paths.config, problem: null, records });
    for (const verb of ["list", "tick"]) {
      const { status, stdout } = cli([verb]);
      expect(status).toBe(0);
      const lines = stdout.split("\n").filter((line) => line.startsWith("unread"));
      expect(lines).toHaveLength(3);
      expect(lines[0]).toContain("broken  Broken grace");
      expect(lines[0]).toContain(REASON);
    }
  });

  it.each<[string, string, RegExp]>([
    ["is not JSON", "{ not json", /not JSON/],
    ["has no automations list", '{"version":1}', /no 'automations' list/],
    ["a newer release wrote", JSON.stringify({ version: 2, automations: [first] }), /newer release/],
  ])("refuses every edit of a file that %s, and writes nothing", (_what, body, problem) => {
    store(body);
    for (const edit of [
      () => save(paths, spec()),
      () => save(paths, spec({ id: "last" })),
      () => setEnabled(paths, "last", true),
      () => setEnabled(paths, "last", false),
      () => remove(paths, "last"),
      () => runNow(paths, "last"),
    ]) {
      expect(edit).toThrow(Refusal);
      expect(edit).toThrow(paths.config);
      expect(edit).toThrow(problem);
    }
    expect(readFileSync(paths.config, "utf8")).toBe(body);
    expect(existsSync(paths.state)).toBe(false);
    expect(readdirSync(join(root, "config", "ralph")).sort()).toEqual(["automations.json", "projects.json"]);
  });

  it("refuses a file that exists but cannot be read", () => {
    rmSync(paths.config);
    mkdirSync(paths.config);
    expect(() => save(paths, spec())).toThrow(/cannot be read \(EISDIR\)/);
  });

  // One CLI start per case, so a loaded host gives each its own time budget.
  it.each([
    ["save", ["--json"]],
    ["enable", ["--id", "last"]],
    ["disable", ["--id", "last"]],
    ["remove", ["--id", "last"]],
    ["run", ["--id", "last"]],
  ])("the CLI's %s exits 2 naming a file that is not JSON", (verb, args) => {
    store("{ not json");
    const result = cli([verb, ...args], verb === "save" ? JSON.stringify(spec()) : "");
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(paths.config);
    expect(readFileSync(paths.config, "utf8")).toBe("{ not json");
  });

  it.each(["list", "tick"])("the CLI's %s exits 0 and says a file is not JSON", (verb) => {
    store("{ not json");
    const result = cli([verb]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`cannot use ${paths.config}: it is not JSON`);
    expect(readFileSync(paths.config, "utf8")).toBe("{ not json");
  });

  it("ticks on over a file it cannot read: nothing starts, dead runs are reaped, cursors stay", () => {
    const run = runNow(paths, "last", new Date("2026-12-07T08:00:00Z"));
    tick(paths, new Date("2026-12-07T08:00:10Z"), () => true);
    const cursors = readState(paths).automations;
    expect(Object.keys(cursors).sort()).toEqual(["first", "last"]);
    store("{ not json");
    const outcome = tick(paths, new Date("2026-12-07T08:31:00Z"), () => false);
    expect([...outcome.started, ...outcome.missed]).toEqual([]);
    expect(outcome.reaped.map((entry) => entry.id)).toEqual([run.id]);
    expect(outcome.unread).toEqual({ file: paths.config, problem: "it is not JSON", records: [] });
    expect(readState(paths)).toEqual({ version: 1, lastTickAt: "2026-12-07T08:31:00.000Z", automations: cursors });
    expect(readFileSync(paths.config, "utf8")).toBe("{ not json");
  });

  it("reads a missing file as no automations, and saves into it", () => {
    rmSync(paths.config);
    expect(listView(paths, new Date(), () => false).unread).toEqual({ file: paths.config, problem: null, records: [] });
    save(paths, spec());
    expect(entries()).toHaveLength(1);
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

  // Without /proc nobody can say when a process started, and the pid alone decides.
  it.skipIf(!existsSync("/proc/stat"))("fails a run whose pid is now a younger process, and starts its next slot", () => {
    project();
    save(paths, spec({ schedule: "*/30 * * * *" }), new Date("2020-12-07T08:00:00Z"));
    const [run] = tick(paths, new Date("2020-12-07T08:30:10Z")).started;
    // Picked up in 2020; the number is this test's own process today.
    const file = join(paths.runs, `${run!.id}.json`);
    writeFileSync(file, JSON.stringify({ ...run, pid: process.pid }));
    const next = tick(paths, new Date("2020-12-07T09:00:10Z"));
    expect(next.reaped.map((entry) => entry.id)).toEqual([run!.id]);
    expect(readRun(paths, run!.id)?.status).toBe("failed");
    expect(next.missed).toEqual([]);
    expect(next.started).toHaveLength(1);
  });

  it("leaves a run alone while its own process works, however late that process started", () => {
    project();
    const snapshot = join(root, "mid-run.json");
    // The precheck copies the record as it stands while exec is at work.
    const created = save(
      paths,
      spec({ precheck: { command: `cat "${paths.runs}"/*.json > "${snapshot}"`, timeoutSeconds: 30 } }),
    );
    // Recorded long before the process that carries it out existed.
    const run = runNow(paths, created.id, new Date("2020-12-07T08:00:00Z"));
    exec(paths, run.id);
    writeFileSync(join(paths.runs, `${run.id}.json`), readFileSync(snapshot));
    expect(readRun(paths, run.id)).toMatchObject({ status: "running", pid: process.pid });
    expect(tick(paths).reaped).toEqual([]);
    expect(readRun(paths, run.id)?.status).toBe("running");
  });
});

/** Put a `git` first on PATH that runs `body` instead of listing worktrees, and is the real git otherwise. */
function brokenListing(body: string): void {
  const real = execFileSync("bash", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "git"), `#!/bin/bash\nif [[ " $* " == *" worktree list "* ]]; then ${body}; fi\nexec "${real}" "$@"\n`);
  chmodSync(join(bin, "git"), 0o755);
  process.env.PATH = `${bin}:${savedPath}`;
}

describe("exec: loop actions", () => {
  it.each(["stop", "pause", "start"])("fails a %s of all loops when git could not list them", (op) => {
    const { loop } = project();
    const created = save(paths, spec({ action: { kind: "loop", op, loops: [] } }));
    brokenListing("echo 'fatal: index busy' >&2; exit 128");
    const run = exec(paths, runNow(paths, created.id).id);
    const reason = `acme-app: could not list the loops to ${op}: git worktree list exited 128: fatal: index busy`;
    expect(run).toMatchObject({ status: "failed", summary: reason });
    expect(readFileSync(run!.logPath, "utf8")).toContain(reason);
    expect(existsSync(join(loop, ".ralph", "control", "inbox"))).toBe(false);
  });

  it.each(["stop", "pause", "start"])("fails a %s of all loops when git outlasts the limit", (op) => {
    project();
    const created = save(paths, spec({ action: { kind: "loop", op, loops: [] } }));
    brokenListing("exec sleep 60");
    const run = exec(paths, runNow(paths, created.id).id, 200);
    const reason = `acme-app: could not list the loops to ${op}: git worktree list timed out`;
    expect(run).toMatchObject({ status: "failed", summary: reason });
    expect(readFileSync(run!.logPath, "utf8")).toContain(reason);
  });

  it("still reaches the other projects when one could not be listed", () => {
    const { loop } = project();
    const other = join(root, "acme-docs");
    mkdirSync(other, { recursive: true });
    const registry = JSON.parse(readFileSync(paths.projects, "utf8"));
    writeFileSync(paths.projects, JSON.stringify([{ id: "acme-docs", path: other }, ...registry]));
    const created = save(paths, spec({ project: null }));
    brokenListing('if [[ "$*" == *acme-docs* ]]; then exit 128; fi');
    const run = exec(paths, runNow(paths, created.id).id);
    expect(run).toMatchObject({
      status: "failed",
      summary: "acme-docs: could not list the loops to stop: git worktree list exited 128",
    });
    expect(existsSync(join(loop, ".ralph", "control", "inbox"))).toBe(true);
  });

  it("is done when the listing worked and holds no loop", () => {
    const { loop } = project();
    rmSync(join(loop, ".ralph"), { recursive: true });
    const created = save(paths, spec());
    expect(exec(paths, runNow(paths, created.id).id)).toMatchObject({
      status: "done",
      summary: "acme-app: no loop to stop",
    });
  });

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
    expect(readFileSync(run!.logPath, "utf8")).toContain("kept the worktree (it holds work)");
  });

  it("keeps a worktree the agent committed in, though its tree is clean", () => {
    project();
    fakeClaude(
      "echo draft > NOTES.md; git add . && git -c user.email=t@example.org -c user.name=t commit --quiet -m work && echo ok",
    );
    const run = exec(paths, runNow(paths, save(paths, promptSpec()).id).id);
    expect(run?.status).toBe("done");
    expect(run?.workspaces[0]!.removed).toBe(false);
    expect(git(run!.workspaces[0]!.path, "log", "-1", "--format=%s")).toBe("work");
  });

  it("keeps a new file though the project's git config hides untracked ones", () => {
    const { repo } = project();
    git(repo, "config", "status.showUntrackedFiles", "no");
    fakeClaude("echo draft > NOTES.md; echo ok");
    const run = exec(paths, runNow(paths, save(paths, promptSpec()).id).id);
    expect(run?.workspaces[0]!.removed).toBe(false);
    expect(existsSync(join(run!.workspaces[0]!.path, "NOTES.md"))).toBe(true);
  });

  it("keeps a worktree whose status git could not report, and logs why", () => {
    project();
    fakeClaude("echo draft > NOTES.md; echo ok");
    const real = execFileSync("bash", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    const fake = join(root, "bin", "git");
    writeFileSync(
      fake,
      `#!/usr/bin/env bash\nif [ "$1" = status ]; then echo "fatal: index is corrupt" >&2; exit 128; fi\nexec "${real}" "$@"\n`,
    );
    chmodSync(fake, 0o755);
    const run = exec(paths, runNow(paths, save(paths, promptSpec()).id).id);
    expect(run?.workspaces[0]!.removed).toBe(false);
    expect(existsSync(join(run!.workspaces[0]!.path, "NOTES.md"))).toBe(true);
    expect(readFileSync(run!.logPath, "utf8")).toContain("git status --porcelain exited 128: fatal: index is corrupt");
  });
});

describe("worktreeState", () => {
  const said = (stdout: string) => ({ status: 0, stdout, stderr: "", timedOut: false });
  const timedOut = { status: null, stdout: "", stderr: "", timedOut: true };
  const failed = { status: 128, stdout: "", stderr: "hint\nfatal: bad\n", timedOut: false };

  it("is clean only when all three commands answered and show nothing", () => {
    expect(worktreeState(said("abc\n"), said(""), said("abc\n"))).toEqual({ kind: "clean" });
    const unknown = (reason: string) => ({ kind: "unknown", reason });
    expect(worktreeState(said("abc"), timedOut, said("abc"))).toEqual(unknown("git status --porcelain timed out"));
    expect(worktreeState(failed, said(""), said("abc"))).toEqual(
      unknown("git rev-parse HEAD (before the run) exited 128: fatal: bad"),
    );
    expect(worktreeState(said(""), said(""), said(""))).toMatchObject({
      kind: "unknown",
      reason: expect.stringContaining("printed no commit"),
    });
  });

  it("holds work when one command shows it, even if another failed", () => {
    expect(worktreeState(failed, said("?? NOTES.md\n"), timedOut)).toEqual({ kind: "work" });
    expect(worktreeState(said("abc"), timedOut, said("def"))).toEqual({ kind: "work" });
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
