// @vitest-environment node
/**
 * `composeServer`, assembled in-process from fakes (#624).
 *
 * The adapters are the real ones over recording executors, and the project
 * read and the exec-free factories are recording fakes, so nothing here spawns
 * a process, reads a real CLI or touches the network: what is pinned is the
 * wiring `main()` used to hold inline — which project keeps which scope, which
 * surface's commands run on which executor, and so under which time limit, and
 * that the scheduled passes read the registry once and the loops only locally.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { composeServer, type ServerDeps } from "./compose";
import { createLearningsFileAdapter } from "./learnings-file-adapter";
import { createProjectSleepAdapter } from "./project-sleep-adapter";
import { coderRoster, type RuntimeSnapshot } from "./contracts";
import type { ExecResult, Invocation } from "./control-adapter";
import type { ProjectEntry, ProjectRegistry, RegisteredProject } from "./projects";
import { createRecordingExecutor, type RecordingExecutor } from "./recording-executor";
import { scratchDir } from "../test-support/test-scratch";

type Exec = ReturnType<ServerDeps["executor"]>;
type Factories = ServerDeps["factories"];

/** A scratch directory in the OS temp dir, never this checkout, removed after the case. */
const tempDir = (label: string): string => scratchDir(`ralph-compose-${label}-`);

/** The registry as an in-memory list the test edits between requests; `lists` counts reads. */
function fakeRegistry(initial: ProjectEntry[]): ProjectRegistry & { entries: ProjectEntry[]; lists: number } {
  const registry = {
    file: "/nonexistent/projects.json",
    readOnly: false,
    entries: initial,
    lists: 0,
    list(): ProjectEntry[] {
      registry.lists += 1;
      return registry.entries.map((entry) => ({ ...entry, roots: [...entry.roots] }));
    },
    add(): RegisteredProject {
      throw new Error("the compose suite adds no project");
    },
    remove(): boolean {
      return false;
    },
    setWorktrees(): ProjectEntry {
      throw new Error("the compose suite sets no worktrees folder");
    },
    checkWorktrees(): { problem: string | null; willCreate: boolean } {
      throw new Error("the compose suite checks no worktrees folder");
    },
  };
  return registry;
}

const entry = (id: string, path: string, roots: string[] = [path]): ProjectEntry => ({
  id,
  path,
  addedAt: "2026-11-01T00:00:00.000Z",
  source: "local",
  roots,
});

/** One `ralph` loop with a checkout at `worktree`, its supervisor dead. */
const snapshotAt = (worktree: string): RuntimeSnapshot => ({
  roster: coderRoster("ralph"),
  loops: [
    {
      worktree,
      identity: "ralph",
      loopStatus: "failed",
      worktreeStatus: "live",
      branch: null,
      state: null,
      stateProblem: null,
      supervisor: "dead",
      presence: null,
    },
  ],
  reconciliation: { orphaned: [], prunable: [] },
});

/** The two harness checkouts the composed surfaces are handed: the config's `cliDir` and `harness`. */
const CLI_DIR = "/nonexistent/cli";
const HARNESS = "/nonexistent/harness";

/** The harness script an invocation runs (`bun <cliDir>/<script> …`), relative to its checkout, or its command. */
const scriptOf = (invocation: Invocation): string => {
  const first = invocation.args[0] ?? "";
  if (!first.endsWith(".ts") && !first.endsWith(".sh")) return invocation.command;
  const home = [CLI_DIR, HARNESS].find((dir) => first.startsWith(`${dir}/`));
  return home === undefined ? basename(first) : first.slice(home.length + 1);
};

/** A project config every surface that reads one accepts. */
const PROJECT_CONFIG = JSON.stringify({ repo: "example/a", baseBranch: "main", loops: ["ralph"] });

function compose(entries: ProjectEntry[], worktree = tempDir("wt"), controls: ExecResult | null = null) {
  const registry = fakeRegistry(entries);
  // One distinct recording executor per call, keyed back to the timeout it was
  // asked for. Every surface's real adapter runs its commands on one of these,
  // so which surface got which executor is read off who received its commands.
  // Nothing answered here starts a loop: `loop-state` and `controls` fall to
  // the default 127, so the read before a start fails and the pass skips it.
  const recorders: RecordingExecutor[] = [];
  const timeoutOf = new Map<Exec, number | undefined>();
  const executor = vi.fn((timeoutMs?: number): Exec => {
    const recorder = createRecordingExecutor()
      .on((invocation) => scriptOf(invocation) === "loop/project-config.ts", { status: 0, stdout: PROJECT_CONFIG, stderr: "" })
      .on({ command: "git" }, { status: 0, stdout: "", stderr: "" });
    if (controls !== null) recorder.on((invocation) => scriptOf(invocation) === "loop/controls.ts", controls);
    recorders.push(recorder);
    timeoutOf.set(recorder.exec, timeoutMs);
    return recorder.exec;
  });
  /** The time limit each call of `script` ran under: the invocation's own, else its executor's. */
  const ranOn = (script: string, where: (invocation: Invocation) => boolean = () => true): (number | undefined)[] =>
    recorders.flatMap((recorder) =>
      recorder.calls
        .filter(({ invocation }) => scriptOf(invocation) === script && where(invocation))
        .map(({ invocation }) => invocation.timeoutMs ?? timeoutOf.get(recorder.exec)),
    );
  /** Every invocation of `script`, on whichever executor. */
  const callsOf = (script: string): Invocation[] =>
    recorders.flatMap((recorder) => recorder.calls.map(({ invocation }) => invocation).filter((invocation) => scriptOf(invocation) === script));
  // Dead with a record, so a pass goes as far as the loop's own reads: its
  // control record, then its state again, which the 127 turns into `unknown`.
  const state = {
    version: 1,
    run: "ralph-run-dead",
    owner: { loop: "ralph", pid: 4242, host: "test" },
    worktree,
    branch: null,
    stage: "iteration",
    iteration: null,
    heartbeat: "2026-11-01T00:00:00.000Z",
    lastEvent: null,
    stopReason: null,
  };
  const local = { roster: coderRoster("ralph"), loops: [{ identity: "ralph", worktree, state, supervisor: "dead" }] };
  const ralphAdapters: { config: Parameters<ServerDeps["ralphAdapter"]>[0]; read: ReturnType<typeof vi.fn>; readLocal: ReturnType<typeof vi.fn> }[] = [];
  const usages: { close: ReturnType<typeof vi.fn> }[] = [];
  const lineupHandlers: Parameters<Factories["lineupHandler"]>[0][] = [];
  const ralphAdapter: ServerDeps["ralphAdapter"] = (config) => {
    const read = vi.fn(async () => snapshotAt(worktree));
    const readLocal = vi.fn(async () => local);
    ralphAdapters.push({ config, read, readLocal });
    return { read, readLocal } as unknown as ReturnType<ServerDeps["ralphAdapter"]>;
  };
  const factories: Factories = {
    interrupt: () => ({}) as unknown as ReturnType<Factories["interrupt"]>,
    usagebarMemory: () => ({ load: () => null, save: () => {} }),
    records: () => ({ readFeed: () => ({ feed: [] }) }) as unknown as ReturnType<Factories["records"]>,
    lineupHandler: (config) => {
      lineupHandlers.push(config);
      return async () => new Response("lineup");
    },
    usage: () => {
      const close = vi.fn();
      usages.push({ close });
      return Object.assign(async () => ({}), { close }) as unknown as ReturnType<Factories["usage"]>;
    },
    chatRunner: () => ({
      claude: () => {
        throw new Error("the compose suite runs no claude");
      },
      redactor: () => {
        throw new Error("the compose suite runs no redactor");
      },
    }),
    redactor: () => () => {
      throw new Error("the compose suite runs no redactor");
    },
    follower: () => ({}) as unknown as ReturnType<Factories["follower"]>,
  };
  const lineup = {} as unknown as ServerDeps["lineup"];
  const log = { out: vi.fn(), err: vi.fn() };
  const composed = composeServer({
    config: {
      host: "127.0.0.1",
      port: 0,
      roots: [],
      rootsOverride: false,
      cliDir: CLI_DIR,
      bunPath: "/nonexistent/bun",
      hosts: [],
    },
    registry,
    shell: { html: "<html></html>", assets: new Map() },
    harness: HARNESS,
    reconciling: { intervalMs: 0, attempts: 3, retryScheduleMinutes: [1], migrationAlertSeconds: 3600 },
    lineup,
    executor,
    ralphAdapter,
    projectSleepAdapter: createProjectSleepAdapter,
    learningsFileAdapter: createLearningsFileAdapter,
    factories,
    log,
  });
  return { composed, registry, executor, recorders, timeoutOf, ranOn, callsOf, ralphAdapters, usages, lineupHandlers, lineup, log, worktree };
}

const get = (path: string): Request => new Request(`http://127.0.0.1${path}`);
const post = (path: string, body: unknown): Request =>
  new Request(`http://127.0.0.1${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** The request scopes' adapters: the reconcile passes build theirs without a project id. */
const scoped = (adapters: ReturnType<typeof compose>["ralphAdapters"]) => adapters.filter((a) => a.config.projectId !== undefined);

describe("composeServer", () => {
  it("is imported and called under the Node environment and serves the registry's projects", async () => {
    const a = tempDir("a");
    const b = tempDir("b");
    const { composed } = compose([entry("a", a), entry("b", b)]);
    const response = await composed.fetch(get("/api/projects"));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { projects: { id: string; path: string }[] };
    expect(body.projects.map((project) => [project.id, project.path])).toEqual([
      ["a", a],
      ["b", b],
    ]);
  });

  it("reuses a project's scope across requests at the same roots", async () => {
    const a = tempDir("a");
    const b = tempDir("b");
    const { composed, ralphAdapters, usages } = compose([entry("a", a), entry("b", b)]);
    await composed.fetch(get("/api/projects"));
    await composed.fetch(get("/api/projects"));
    expect(scoped(ralphAdapters).map((adapter) => adapter.config.projectId)).toEqual(["a", "b"]);
    expect(usages).toHaveLength(2);
  });

  it("drops a removed or re-rooted project's scope and closes its usage source", async () => {
    const a = tempDir("a");
    const b = tempDir("b");
    const { composed, registry, ralphAdapters, usages } = compose([entry("a", a), entry("b", b)]);
    await composed.fetch(get("/api/projects"));
    const [usageA, usageB] = usages;
    // `a` is removed; `b` is now observed at another root.
    const moved = tempDir("b-moved");
    registry.entries = [entry("b", b, [moved])];
    await composed.fetch(get("/api/projects"));
    expect(usageA!.close).toHaveBeenCalledTimes(1);
    expect(usageB!.close).toHaveBeenCalledTimes(1);
    const adapters = scoped(ralphAdapters);
    expect(adapters).toHaveLength(3);
    expect(adapters[2]!.config).toMatchObject({ projectId: "b", roots: [moved] });
    expect(usages).toHaveLength(3);
    expect(usages[2]!.close).not.toHaveBeenCalled();
  });

  it("pins lineup, Jav, intake and the sleep to each project, once per project", async () => {
    const a = tempDir("a");
    const b = tempDir("b");
    const { composed, lineupHandlers, lineup, callsOf } = compose([entry("a", a), entry("b", b)]);
    await composed.fetch(get("/api/projects"));
    await composed.fetch(get("/api/projects"));
    expect(lineupHandlers).toHaveLength(2);
    expect(lineupHandlers[0]!.adapter).toBe(lineup);
    expect(lineupHandlers[1]!.adapter).toBe(lineup);
    expect(lineupHandlers.map((config) => config.project)).toEqual(["a", "b"]);
    for (const id of ["a", "b"]) {
      await composed.fetch(get(`/api/p/${id}/jav`));
      await composed.fetch(get(`/api/p/${id}/intake`));
      await composed.fetch(get(`/api/p/${id}/sleep`));
    }
    // Jav reads its project's block by id and its roster by root.
    expect(callsOf("models/jav.ts").map(({ env }) => [env?.RALPH_PROJECT_ID, env?.RALPH_PROJECT])).toEqual([
      ["a", a],
      ["b", b],
    ]);
    expect(callsOf("clerk/clerk-intake.ts").map(({ env }) => env?.RALPH_PROJECT)).toEqual([a, b]);
    // The sleep runs the harness's CLI in each project's own checkout.
    const sleeps = callsOf("loop/project-sleep.ts");
    expect(sleeps.map(({ cwd }) => cwd)).toEqual([a, b]);
    expect(new Set(sleeps.map(({ args }) => args[0])).size).toBe(1);
  });

  it("hands the agents adapter a project's own worktrees folder, and none to a project without one", async () => {
    const a = tempDir("a");
    const b = tempDir("b");
    const folder = join(tempDir("agents"), "a");
    const { composed } = compose([{ ...entry("a", a), worktrees: folder }, entry("b", b)]);
    // The folder is never on a command line; the guide is where the adapter says it.
    const worktreesOf = async (id: string): Promise<string | undefined> => {
      const response = await composed.fetch(get(`/api/p/${id}/agents/guide`));
      expect(response.status).toBe(200);
      return ((await response.json()) as { values: { worktrees: string } | null }).values?.worktrees;
    };
    expect(await worktreesOf("a")).toBe(folder);
    // Without one, the adapter's own default under the workspaces home.
    const fallback = await worktreesOf("b");
    expect(fallback).toBeDefined();
    expect(fallback).not.toBe(folder);
    expect(basename(fallback!)).toBe("b");
  });

  it("asks a loop's control record once for the health read and the control views, until it moves", async () => {
    const worktree = tempDir("wt");
    mkdirSync(join(worktree, ".ralph", "logs"), { recursive: true });
    const { composed, callsOf } = compose([entry("a", tempDir("a")), entry("b", tempDir("b"))], worktree, { status: 0, stdout: "null", stderr: "" });
    for (let i = 0; i < 3; i += 1) {
      expect((await composed.fetch(get("/api/p/a/controls"))).status).toBe(200);
      expect((await composed.fetch(get("/api/p/a/loops/ralph/control"))).status).toBe(200);
      expect((await composed.fetch(get("/api/projects/health?selected=a"))).status).toBe(200);
    }
    expect(callsOf("loop/controls.ts")).toHaveLength(1);
    writeFileSync(join(worktree, ".ralph", "logs", "controls.json"), "{}\n");
    await composed.fetch(get("/api/p/a/controls"));
    expect(callsOf("loop/controls.ts")).toHaveLength(2);
  });

  it("hands every surface the executor made for its own timeout", async () => {
    const a = tempDir("a");
    const worktree = tempDir("wt");
    mkdirSync(join(worktree, ".ralph", "logs"), { recursive: true });
    const { composed, ranOn, callsOf, recorders, timeoutOf, ralphAdapters } = compose([entry("a", a)], worktree);

    // Onboarding, built with the server, on the 240s executor: a setup read
    // probes the checkout with `git`, and nothing else has run a command yet.
    const setup = await composed.fetch(get("/api/p/a/setup"));
    expect(setup.status).toBe(200);
    expect(ranOn("git").length).toBeGreaterThan(0);
    for (const timeout of ranOn("git")) expect(timeout).toBe(240_000);

    // Control, lifecycle and the reconciler on the default executor: the pass
    // reads a dead loop's state again through lifecycle, and the watchdog lists the
    // project's PRs through the reconciler.
    await composed.reconcile();
    await composed.watchMigrations();
    expect(ranOn("loop/loop-state.ts").length).toBeGreaterThan(0);
    for (const timeout of ranOn("loop/loop-state.ts")) expect(timeout).toBeUndefined();
    const listed = ranOn("gh", (invocation) => invocation.args.includes("migration-applied"));
    expect(listed).toEqual([undefined]);
    await composed.fetch(get("/api/p/a/controls"));
    expect(ranOn("loop/controls.ts").length).toBeGreaterThan(0);
    for (const timeout of ranOn("loop/controls.ts")) expect(timeout).toBeUndefined();
    // The project read, in the passes and the request scopes alike, gets the default one too.
    expect(ralphAdapters.length).toBeGreaterThan(0);
    for (const adapter of ralphAdapters) {
      expect(timeoutOf.has(adapter.config.exec!)).toBe(true);
      expect(timeoutOf.get(adapter.config.exec!)).toBeUndefined();
    }
    // One default executor shared by control, lifecycle and the reconciler.
    const holding = (script: string) => recorders.filter((recorder) => recorder.calls.some(({ invocation }) => scriptOf(invocation) === script));
    expect(holding("loop/loop-state.ts")).toEqual(holding("loop/controls.ts"));
    // The reconciler's migration list, not onboarding's own `gh` probes.
    const reconciler = recorders.filter((recorder) =>
      recorder.calls.some(({ invocation }) => invocation.command === "gh" && invocation.args.includes("migration-applied")),
    );
    expect(reconciler).toEqual(holding("loop/loop-state.ts"));
    expect(holding("loop/loop-state.ts")).toHaveLength(1);

    // Agents: the guide reads the project config over the network-bound executor.
    await composed.fetch(get("/api/p/a/agents/guide"));
    expect(ranOn("loop/project-config.ts", (invocation) => invocation.cwd !== undefined && invocation.cwd.startsWith(a))).toEqual([120_000]);

    // The doctor runs when its route resolves a loop.
    await composed.fetch(post("/api/p/a/doctor", { loop: "ralph" }));
    expect(ranOn("plugins/plugin-doctor.ts").length).toBeGreaterThan(0);
    for (const timeout of ranOn("plugins/plugin-doctor.ts")) expect(timeout).toBe(240_000);

    // The sleep and the ticket reads each carry their own limit; Jav and intake have their executor's.
    await composed.fetch(get("/api/p/a/sleep"));
    await composed.fetch(get("/api/p/a/jav"));
    await composed.fetch(get("/api/p/a/intake"));
    await composed.fetch(get("/api/p/a/ticket?number=7"));
    await composed.fetch(get("/api/p/a/ticket/openers"));
    expect(ranOn("loop/project-sleep.ts")).toEqual([20_000]);
    expect(ranOn("tracker/tracker.ts")).toEqual([30_000]);
    expect(ranOn("plugins/ticket-openers.ts")).toEqual([160_000]);
    expect(ranOn("models/jav.ts")).toEqual([20_000]);
    expect(ranOn("clerk/clerk-intake.ts")).toEqual([20_000]);

    // Filing a learning publishes and opens an issue, so it waits as long as a handback.
    await composed.fetch(post("/api/p/a/learnings/file", { slug: "a-learning", scope: "harness" }));
    expect(ranOn("review/findings.ts")).toEqual([240_000]);
    await composed.fetch(get("/api/p/a/claude-accounts"));
    await composed.fetch(get("/api/automations"));
    await composed.fetch(post("/api/p/a/repos", { action: "cap", max: 3 }));
    expect(ranOn("runners/claude-account.ts")).toEqual([20_000]);
    expect(ranOn("automations/automations.ts")).toEqual([30_000]);
    expect(ranOn("projects/projects.ts")).toEqual([230_000]);
    await composed.fetch(get("/api/p/a/connectors"));
    await composed.fetch(get("/api/p/a/evals"));
    expect(ranOn("connectors/connectors.ts")).toEqual([30_000]);
    expect(ranOn("evals/experiments.ts")).toEqual([60_000]);
    // Two harness checkouts: these three run from the harness, the rest from the one the pages read.
    const ranFrom = (script: string) => callsOf(script).map(({ args }) => args[0]);
    for (const script of ["runners/claude-account.ts", "connectors/connectors.ts", "evals/experiments.ts"]) expect(ranFrom(script)).toEqual([join(HARNESS, script)]);
    for (const script of ["plugins/plugin-doctor.ts", "review/findings.ts", "automations/automations.ts", "projects/projects.ts"]) expect(ranFrom(script)).toEqual([join(CLI_DIR, script)]);
    expect(callsOf("review/findings.ts")[0]!.env.RALPH_JOURNAL_HOME).toBe(CLI_DIR);
    for (const script of ["connectors/connectors.ts", "evals/experiments.ts"]) expect(callsOf(script)[0]!.env.RALPH_PROJECT_ID).toBe("a");

    // The handback runs when a chat's Unblock & resume is confirmed. What the
    // adapters then answer is not this test's subject; whose executor is.
    const started = await composed.fetch(post("/api/p/a/chat", { loop: "ralph" }));
    expect(started.status).toBe(201);
    const { id } = (await started.json()) as { id: string };
    await composed.fetch(post(`/api/p/a/chat/${id}/handback`, { summary: "go on", confirm: true }));
    expect(ranOn("records/publish-journal.ts")).toEqual([240_000]);

    // composeServer asks for the 240s executor once per surface; this fake
    // answers each ask with a new one (`main()` shares one, which is fine:
    // an executor holds no state).
    expect(recorders.filter((recorder) => timeoutOf.get(recorder.exec) === 240_000)).toHaveLength(2);
    composed.chats.stopAll();
  });

  it("takes one harness reading for the page and the notification, on an executor that outlasts the CLI", async () => {
    const a = tempDir("a");
    const b = tempDir("b");
    const { composed, ranOn, callsOf, recorders, ralphAdapters, worktree } = compose([entry("a", a), entry("b", b)]);
    const commit = "a".repeat(40);
    for (const recorder of recorders) {
      recorder.on((invocation) => scriptOf(invocation) === "loop/push-notification.ts", { status: 0, stdout: "raised\n", stderr: "" });
      recorder.on((invocation) => invocation.args[1] === "told", { status: 0, stdout: "", stderr: "" });
      recorder.on((invocation) => scriptOf(invocation) === "loop/harness-version.ts", {
        status: 0,
        stdout: JSON.stringify({
          version: 1,
          loops: "found",
          checkouts: [
            {
              path: "/h/ralph",
              state: "behind",
              reason: null,
              missing: { count: 1, oldestAt: "2026-12-01T00:00:00.000Z", oldestCommit: commit, subjects: ["one"], more: 0 },
              update: { command: "git -C /h/ralph pull --ff-only" },
              owed: true,
              own: [worktree],
              loops: [{ worktree, harness: "old", reload: { state: "asked", why: null, ticket: null } }],
            },
          ],
        }),
        stderr: "",
      });
    }
    // Nothing is read until somebody asks, and the first pass does not wait for the answer.
    expect(ralphAdapters).toHaveLength(0);
    await composed.watchHarness();
    expect(callsOf("loop/push-notification.ts")).toEqual([]);
    const view = async () => (await (await composed.fetch(get("/api/harness-version"))).json()) as { readAt: string | null; checkouts: { loops: unknown[] }[] };
    await vi.waitFor(async () => expect((await view()).readAt).not.toBeNull());
    expect((await view()).checkouts.map(({ loops }) => loops)).toEqual([[{ project: "a", loop: "ralph", harness: "old", reload: { state: "asked", why: null, ticket: null } }]]);
    expect(callsOf("loop/harness-version.ts").map(({ args }) => args.slice(1))).toEqual([
      ["--json", "--start", `${CLI_DIR}/start.sh`, "--worktree", worktree],
    ]);

    await composed.watchHarness();
    await composed.watchHarness();
    expect(callsOf("loop/push-notification.ts").map(({ env }) => env.RALPH_PROJECT_ID)).toEqual(["a"]);
    expect(callsOf("loop/harness-version.ts").slice(1).map(({ args }) => args.slice(1))).toEqual([["told", "--checkout", "/h/ralph", "--commit", commit]]);
    expect(ranOn("loop/harness-version.ts")).toEqual([110_000, 110_000]);
  });

  it("runs one reconcile and one watchdog pass on demand, each on one registry read and the local read only", async () => {
    const a = tempDir("a");
    const b = tempDir("b");
    const { composed, registry, ralphAdapters, log, ranOn } = compose([entry("a", a), entry("b", b)]);

    const before = registry.lists;
    await composed.reconcile();
    expect(registry.lists).toBe(before + 1);

    await composed.watchMigrations();
    expect(registry.lists).toBe(before + 2);
    // The watchdog lists each project's migration PRs once.
    expect(ranOn("gh", (invocation) => invocation.args.includes("migration-applied"))).toHaveLength(2);

    // Two passes over two projects, each with its own adapter, and no request scope built.
    expect(ralphAdapters).toHaveLength(4);
    expect(scoped(ralphAdapters)).toHaveLength(0);
    for (const adapter of ralphAdapters) {
      expect(adapter.readLocal).toHaveBeenCalledTimes(1);
      expect(adapter.read).not.toHaveBeenCalled();
    }
    const errors = log.err.mock.calls.map(([line]) => String(line));
    expect(errors.filter((line) => line.includes("pass failed"))).toEqual([]);
  });
});
