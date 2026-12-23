// @vitest-environment node
/**
 * A command to an agent of a project with several repositories (#927), through
 * the real handler: it reaches the supervisor in each, a refusal names its
 * repository, and an agent of a project of one repository is sent what it was.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { coderRoster, type FrontierRead, type Liveness, type RuntimeSnapshot, type Stage } from "./contracts";
import { createRalphControlAdapter, type Invocation } from "./control-adapter";
import { createRalphLifecycleAdapter } from "./lifecycle-adapter";
import { createRecordingExecutor } from "./recording-executor";
import { createHandler } from "./server";
import { scratchDir } from "../test-support/test-scratch";

interface At {
  liveness: Liveness;
  stage?: Stage;
}

/** One agent, `ralph`, with a supervisor in each repository named; `repos: null` is a project of one. */
function machine(at: Record<string, At>, repos: string[] | null = Object.keys(at)) {
  const root = scratchDir("ralph-control-repos-");
  const worktree = (repo: string): string => join(root, repo);
  const state = (repo: string) => ({
    version: 1 as const, run: `run-${repo}`, owner: { loop: "ralph", pid: null, host: "test" }, worktree: worktree(repo), branch: null,
    stage: at[repo]!.stage ?? ("gate" as const), iteration: { index: 1, max: 10 }, heartbeat: "2026-12-20T00:00:00.000Z", lastEvent: null, stopReason: null,
  });
  for (const repo of Object.keys(at)) {
    mkdirSync(join(worktree(repo), ".ralph", "logs"), { recursive: true });
    writeFileSync(join(worktree(repo), ".ralph", "logs", "state.json"), JSON.stringify(state(repo)));
  }
  const runtime: RuntimeSnapshot = {
    roster: coderRoster("ralph"),
    loops: Object.entries(at).map(([repo, { liveness }]) => ({
      worktree: worktree(repo), ...(repos === null ? {} : { repo }), identity: "ralph", loopStatus: "running", worktreeStatus: "live", branch: null,
      state: state(repo), stateProblem: null, supervisor: liveness, presence: null,
    })),
    reconciliation: { orphaned: [], prunable: [] },
    ...(repos === null ? {} : { frontier: { readAt: "2026-12-20T00:00:00.000Z", view: null, problem: null, repos: repos.map((key, index) => ({ key, slug: `example-org/${key}`, home: index === 0 })) } as unknown as FrontierRead }),
  };
  const started: string[] = [];
  const { exec } = createRecordingExecutor({
    fallback: (invocation: Invocation) => {
      const repo = Object.keys(at).find((key) => invocation.cwd === worktree(key));
      const script = invocation.args[0] ?? "";
      if (invocation.command.endsWith("start.sh") && repo !== undefined) {
        started.push(repo);
        return { status: 0, stdout: "Started Ralph supervisor (pid 5151); waits 300s, runs up to 50 iterations.\n", stderr: "" };
      }
      if (script.endsWith("loop/controls.ts")) return { status: 0, stdout: "null", stderr: "" };
      if (script.endsWith("loop/loop-state.ts") && repo !== undefined) {
        return { status: 0, stdout: JSON.stringify({ self: worktree(repo), loops: [{ worktree: worktree(repo), worktreeStatus: "live", loopStatus: "stale", branch: null, state: state(repo), stateProblem: null, supervisor: at[repo]!.liveness }], reconciliation: { orphaned: [], prunable: [] } }), stderr: "" };
      }
      return { status: 1, stdout: "", stderr: `unexpected: ${invocation.command} ${invocation.args.join(" ")}` };
    },
  });
  const control = (path: string) => createRalphControlAdapter({ cliDir: "/harness", root: path, bunPath: "bun", exec });
  const handler = createHandler({
    adapter: { read: () => Promise.resolve(runtime) },
    shell: "<html></html>",
    clock: () => ({ nowMs: Date.parse("2026-12-20T00:00:10.000Z") }),
    controls: (target) => ({ adapter: control(target.worktree) }),
    lifecycle: (target) => ({ control: control(target.worktree), lifecycle: createRalphLifecycleAdapter({ cliDir: "/harness", root: target.worktree, bunPath: "bun", startScript: "/harness/start.sh", exec }) }),
  });
  const post = async (path: string, body: unknown) => {
    const response = await handler(new Request(`http://127.0.0.1${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  /** The commands that landed in each checkout's inbox. */
  const sent = () =>
    Object.fromEntries(
      Object.keys(at).map((repo) => {
        const inbox = join(worktree(repo), ".ralph", "control", "inbox");
        const files = existsSync(inbox) ? readdirSync(inbox).filter((name) => !name.startsWith(".")) : [];
        return [repo, files.map((name) => JSON.parse(readFileSync(join(inbox, name), "utf8")) as Record<string, unknown>).map(({ command, run }) => `${String(command)} ${String(run)}`)];
      }),
    );
  return { post, sent, started: () => started.sort(), worktree };
}

const STOP = { loop: "ralph", action: "stop", run: "run-web", kind: "completed", why: "enough", confirm: true, id: "s-1" };

describe("a command to an agent with a supervisor in two repositories", () => {
  it("stops both, each by its own run", async () => {
    const m = machine({ api: { liveness: "alive" }, web: { liveness: "alive", stage: "iteration" } });
    const { status, body } = await m.post("/api/control", STOP);
    expect(status, JSON.stringify(body)).toBe(200);
    expect(m.sent()).toEqual({ api: ["stop run-api"], web: ["stop run-web"] });
    expect(body).toMatchObject({ outcome: "applied", repos: [{ repo: "api", ok: true }, { repo: "web", ok: true }] });
  });

  it("names the repository whose supervisor refused, and the other's stop stands", async () => {
    const m = machine({ api: { liveness: "alive", stage: "iteration" }, web: { liveness: "alive" } });
    // Its inbox cannot be written: a file stands where the folder goes.
    writeFileSync(join(m.worktree("web"), ".ralph", "control"), "");
    const { body } = await m.post("/api/control", { ...STOP, run: "run-api" });
    expect(m.sent().api).toEqual(["stop run-api"]);
    expect(body.repos).toMatchObject([{ repo: "api", ok: true }, { repo: "web", ok: false }]);
    expect(body.outcome).not.toBe("applied");
    expect(body.why).toMatch(/^web: .*Done in api$/s);
  });

  it("leaves one that is not running alone: its next start would obey what it found", async () => {
    const m = machine({ api: { liveness: "alive", stage: "iteration" }, web: { liveness: "dead", stage: "stopped" } });
    expect((await m.post("/api/control", { loop: "ralph", action: "pause", id: "p-1" })).body.outcome).toBe("applied");
    expect(m.sent()).toMatchObject({ api: [expect.stringMatching(/^pause/)], web: [] });
  });

  it("sends a command about one ticket only to the supervisor that has it", async () => {
    const m = machine({ api: { liveness: "alive" }, web: { liveness: "alive", stage: "iteration" } });
    const { body } = await m.post("/api/control", { loop: "ralph", action: "retry-phase", run: "run-web", id: "r-1" });
    expect(m.sent().api).toEqual([]);
    expect(body).not.toHaveProperty("repos");
  });

  it("starts the ones that are down", async () => {
    const both = machine({ api: { liveness: "dead", stage: "stopped" }, web: { liveness: "dead", stage: "stopped" } });
    expect((await both.post("/api/start", { loop: "ralph" })).body).toMatchObject({ outcome: "started", repos: [{ repo: "api", ok: true }, { repo: "web", ok: true }] });
    expect(both.started()).toEqual(["api", "web"]);
    const one = machine({ api: { liveness: "alive", stage: "iteration" }, web: { liveness: "dead", stage: "stopped" } });
    expect((await one.post("/api/start", { loop: "ralph" })).body.repos).toMatchObject([{ repo: "web", ok: true }]);
    expect(one.started()).toEqual(["web"]);
  });
});

describe("a command to an agent of a project of one repository", () => {
  it("goes to its one checkout, and the answer has the shape it had", async () => {
    const m = machine({ api: { liveness: "alive", stage: "iteration" } }, null);
    const { body } = await m.post("/api/control", { ...STOP, run: "run-api" });
    expect(m.sent()).toEqual({ api: ["stop run-api"] });
    expect(body.outcome).toBe("applied");
    expect(body).not.toHaveProperty("repos");
    const down = machine({ api: { liveness: "dead", stage: "stopped" } }, null);
    expect((await down.post("/api/start", { loop: "ralph" })).body).not.toHaveProperty("repos");
    expect(down.started()).toEqual(["api"]);
  });
});
