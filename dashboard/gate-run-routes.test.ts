// @vitest-environment node
/**
 * The Settings page's Run routes (#690): `POST /api/settings/gates/run` runs
 * one of the config's gates by name in the project's checkout, answering at
 * once with the run `running`; `GET` on the same path reads it, for polling.
 * Real gate commands over a fake agents adapter, asked through the composed
 * local server (`createHandler`) and the gate runner it builds.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { subprocessSuite } from "../test-support/test-timeouts";
import type { AgentsDeps } from "./agents";
import { parseAgentConfig } from "./agents-adapter";
import type { GateRunAnswer, GateRunStopAnswer, GateRunView, SettingsSuggestionsView, WorktreesFolderCheck } from "./contracts";
import type { ExecResult } from "./control-adapter";
import { createGateRunner } from "./gate-run";
import { localWorld } from "./local-world";
import type { RalphAdapter } from "./adapter";
import { dispatchRoute } from "./route-table";
import { createHandler, type HandlerOptions, type ProjectScope } from "./server";

subprocessSuite("runs gate commands under bash through the Settings routes");

const ROOT = mkdtempSync(path.join(os.tmpdir(), "gate-run-routes-"));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const RUN_PATH = "/api/settings/gates/run";
const STOP_PATH = "/api/settings/gates/stop";

const CONFIG: ExecResult = {
  status: 0,
  stdout: JSON.stringify({
    repo: "o/r",
    owner: "o",
    baseBranch: "main",
    displayName: "Proj",
    loops: ["nova"],
    gates: { ok: "echo fine", bad: "echo nope >&2; exit 4", slow: "sleep 30" },
    requiredChecks: [],
  }),
  stderr: "",
};

const deps = (config: ExecResult = CONFIG): AgentsDeps =>
  ({
    agents: { root: ROOT, project: "proj", readConfig: async () => parseAgentConfig(config) },
  }) as unknown as AgentsDeps;

type Local = (request: Request) => Promise<Response>;

/**
 * The composed local server over one project whose checkout is ROOT. Each
 * server builds its own gate runner, so a case that wants a fresh runner asks
 * for a fresh server.
 */
const server = (agents: () => AgentsDeps = () => deps(), registry?: unknown): Local => {
  const scope: ProjectScope = {
    project: { id: "proj", path: ROOT, addedAt: "2026-10-01T00:00:00.000Z", source: "local" },
    adapter: { read: async () => Promise.reject(new Error("not in this test")) } as unknown as RalphAdapter,
  };
  return createHandler({
    projects: () => [scope],
    shell: "<html>shell</html>",
    agents,
    ...(registry === undefined ? {} : { registry: registry as HandlerOptions["registry"] }),
  });
};

const send = (local: Local, path: string, init: RequestInit = {}): Promise<Response> =>
  local(new Request(`http://127.0.0.1${path}`, { ...init, headers: { "sec-fetch-site": "same-origin", ...(init.headers as Record<string, string> | undefined) } }));

const post = (local: Local, body: unknown): Promise<Response> =>
  send(local, RUN_PATH, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

const stop = (local: Local): Promise<Response> => send(local, STOP_PATH, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });

const read = async (local: Local): Promise<GateRunView | null> => ((await (await send(local, RUN_PATH)).json()) as GateRunAnswer).run;

/** Poll GET until the run has settled, bounded so a stuck run fails the test rather than hanging it. */
const settled = async (local: Local, withinMs = 10_000): Promise<GateRunView> => {
  const deadline = Date.now() + withinMs;
  for (;;) {
    const run = await read(local);
    if (run !== null && run.state !== "running") return run;
    if (Date.now() > deadline) throw new Error(`gate run still ${run?.state ?? "absent"} after ${withinMs}ms`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

describe("the gate run routes", () => {
  it("answers GET with no run before any has started", async () => {
    expect(await read(server())).toBeNull();
  });

  it("starts a passing gate at once and reports it passed", async () => {
    const local = server();
    const response = await post(local, { gate: "ok" });
    expect(response.status).toBe(200);
    const { run } = (await response.json()) as GateRunAnswer;
    expect(run).toMatchObject({ gate: "ok", command: "echo fine", state: "running" });
    expect(await settled(local)).toMatchObject({ state: "passed", exitCode: 0, output: "fine" });
  });

  it("reports a failing gate's exit code and output", async () => {
    const local = server();
    expect((await post(local, { gate: "bad" })).status).toBe(200);
    expect(await settled(local)).toMatchObject({ state: "failed", exitCode: 4, output: "nope" });
  });

  it("times a slow gate out, and refuses a second start while it runs", async () => {
    // The refusal through the composed server, over the runner it builds.
    const local = server();
    expect((await post(local, { gate: "slow" })).status).toBe(200);
    const refused = await post(local, { gate: "ok" });
    expect(refused.status).toBe(409);
    const body = (await refused.json()) as { error: string; message: string };
    expect(body.error).toBe("GateRunInFlight");
    expect(body.message).toContain("'slow'");
    // Not queued: the run on record is still the first.
    expect(await read(local)).toMatchObject({ gate: "slow", state: "running" });
    expect((await stop(local)).status).toBe(200);
    // The timeout through the Settings group itself: the server's runner has
    // the 20-minute default limit and takes none, so a short one is injected here.
    const world = localWorld({ settings: { agents: () => deps(), gates: createGateRunner({ limitMs: 2000, killGraceMs: 200 }) } });
    const dispatch = (method: string, body?: unknown) =>
      dispatchRoute(world, {
        method,
        unscopedPath: RUN_PATH,
        scope: "project",
        search: new URLSearchParams(),
        context: { request: new Request(`http://127.0.0.1${RUN_PATH}`, body === undefined ? {} : { method, body: JSON.stringify(body) }) },
      });
    expect(await dispatch("POST", { gate: "slow" })).toMatchObject({ kind: "answer", status: 200 });
    const deadline = Date.now() + 10_000;
    let run: GateRunView | null = null;
    for (;;) {
      const answer = await dispatch("GET");
      run = answer.kind === "answer" ? (answer.body as GateRunAnswer).run : null;
      if ((run !== null && run.state !== "running") || Date.now() > deadline) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(run).toMatchObject({ gate: "slow", state: "timeout", exitCode: null });
  });

  it("refuses a gate the config does not have, naming the ones it does", async () => {
    const response = await post(server(), { gate: "deploy" });
    expect(response.status).toBe(404);
    const body = (await response.json()) as { error: string; message: string };
    expect(body.error).toBe("UnknownGate");
    expect(body.message).toContain("'ok', 'bad', 'slow'");
  });

  it("refuses a request that names no gate", async () => {
    const local = server();
    expect((await post(local, {})).status).toBe(400);
    expect((await post(local, { gate: "  " })).status).toBe(400);
    expect(await read(local)).toBeNull();
  });

  it("answers 502 when the config cannot be read", async () => {
    const response = await post(server(() => deps({ status: 1, stdout: "", stderr: "no config" })), { gate: "ok" });
    expect(response.status).toBe(502);
    expect(((await response.json()) as { error: string }).error).toBe("ConfigUnreadable");
  });

  it("serves GET and POST only", async () => {
    const response = await send(server(), RUN_PATH, { method: "DELETE" });
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET, POST");
  });
});

describe("Run all and Stop", () => {
  const ALL: ExecResult = {
    status: 0,
    stdout: JSON.stringify({ repo: "o/r", owner: "o", baseBranch: "main", loops: ["nova"], gates: { first: "echo one", second: "echo two" }, requiredChecks: [] }),
    stderr: "",
  };

  it("runs every gate of the config in order as one run", async () => {
    const local = server(() => deps(ALL));
    const response = await post(local, { all: true });
    expect(response.status).toBe(200);
    const { run } = (await response.json()) as GateRunAnswer;
    expect(run?.sequence?.map((step) => step.gate)).toEqual(["first", "second"]);
    const done = await settled(local);
    expect(done.state).toBe("passed");
    expect(done.sequence?.map((step) => step.state)).toEqual(["passed", "passed"]);
  });

  it("refuses a request naming a gate and all at once", async () => {
    expect((await post(server(), { gate: "ok", all: true })).status).toBe(400);
  });

  it("answers 404 for Run all over a config with no gates", async () => {
    const none: ExecResult = { status: 0, stdout: JSON.stringify({ repo: "o/r", owner: "o", baseBranch: "main", loops: ["nova"], requiredChecks: [] }), stderr: "" };
    const response = await post(server(() => deps(none)), { all: true });
    expect(response.status).toBe(404);
    expect(((await response.json()) as { message: string }).message).toBe("the config has no gates to run");
  });

  it("stops the run in flight, and says when there was none", async () => {
    const local = server();
    expect(((await (await stop(local)).json()) as GateRunStopAnswer).stopped).toBe(false);
    expect((await post(local, { gate: "slow" })).status).toBe(200);
    const answer = (await (await stop(local)).json()) as GateRunStopAnswer;
    expect(answer.stopped).toBe(true);
    expect(await settled(local)).toMatchObject({ gate: "slow", state: "stopped" });
  });
});

describe("the suggestions and folder check reads", () => {
  it("answers the suggestions off the main checkout", async () => {
    const agents = () =>
      ({
        agents: {
          root: ROOT,
          project: "proj",
          readConfig: async () => parseAgentConfig(CONFIG),
          reportedChecks: async () => ({ ok: true, value: ["ci"] }),
          untrackedEnvFiles: async () => ({ ok: true, value: [] }),
        },
      }) as unknown as AgentsDeps;
    const response = await send(server(agents), "/api/settings/suggestions");
    expect(response.status).toBe(200);
    expect((await response.json()) as SettingsSuggestionsView).toMatchObject({ packageManager: null, gates: [], checks: ["ci"] });
  });

  it("checks a folder through the registry, and needs one to check", async () => {
    const asked: string[] = [];
    const registry = {
      setWorktrees: () => ({}),
      checkWorktrees: (_id: string, folder: string) => {
        asked.push(folder);
        return { problem: folder.startsWith("/") ? null : `must be an absolute path; got '${folder}'`, willCreate: true };
      },
    };
    const agents = () => ({ agents: { root: ROOT, project: "proj", worktreesInFolder: async () => ({ ok: true, value: 2 }) } }) as unknown as AgentsDeps;
    const local = server(agents, registry);
    const check = (query: string): Promise<Response> => send(local, `/api/settings/worktrees/check${query}`);
    expect((await (await check("?folder=%2Fsrv%2Fagents")).json()) as WorktreesFolderCheck).toEqual({ folder: "/srv/agents", problem: null, willCreate: true, staying: 2 });
    expect(((await (await check("?folder=agents")).json()) as WorktreesFolderCheck).problem).toContain("absolute path");
    expect((await check("")).status).toBe(400);
    expect(asked).toEqual(["/srv/agents", "agents"]);
  });
});
