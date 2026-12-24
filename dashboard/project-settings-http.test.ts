// @vitest-environment node
/**
 * The settings of a project of two repositories (#928), over the real server:
 * real clones and the real harness CLIs, with `gh` alone stood in for.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { bunPath } from "./fixtures";
import { reposHost, type ReposHost } from "../test-support/repos-host";
import { fileScratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";

subprocessSuite("starts the dashboard server, git and the harness's CLIs");

let host: ReposHost;
let server: ChildProcess | null = null;
let origin = "";

function startServer(): Promise<string> {
  const child = spawn(bunPath(), [join(import.meta.dirname, "server.ts")], {
    env: { ...host.env, RALPH_DASHBOARD_PORT: "0", RALPH_DASHBOARD_ROOTS: "", RALPH_DASHBOARD_RECONCILE_MS: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server = child;
  return new Promise((resolve, reject) => {
    let said = "";
    const read = (chunk: Buffer): void => {
      said += chunk.toString();
      const found = /listening on (http:\/\/\S+)/.exec(said);
      if (found !== null) resolve(found[1]!);
    };
    child.stdout!.on("data", read);
    child.stderr!.on("data", read);
    child.on("exit", (code) => reject(new Error(`the server exited (${String(code)}):\n${said}`)));
  });
}

const ask = async (method: string, path: string, body?: unknown) => {
  const response = await fetch(`${origin}/api/p/acme-api${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) });
  return { status: response.status, body: (await response.json()) as Record<string, any> };
};
const file = () => JSON.parse(readFileSync(host.projectFile, "utf8")) as Record<string, any>;
const branches = (root: string): string[] => host.git(root, "ls-remote", "--heads", "origin").split("\n").map((line) => line.split("refs/heads/")[1]!).sort();

describe("the settings of a project", () => {
  beforeAll(async () => {
    host = reposHost(fileScratchDir("ralph-project-settings-"));
    origin = await startServer();
    const added = await fetch(`${origin}/api/projects`, { method: "POST", body: JSON.stringify({ source: "local", path: host.api }), headers: { "content-type": "application/json" } });
    expect(added.status).toBe(201);
  });
  afterAll(() => {
    server?.kill("SIGKILL");
  });

  it("are each about one repository, and the cap and the tracker about them all", async () => {
    // One repository: its settings say nothing of repositories, and a cap makes the project a file.
    const alone = await ask("GET", "/settings");
    expect(alone.body).toMatchObject({ config: { repo: "example-org/acme-api", merge: { by: "loop" } } });
    for (const key of ["repo", "repos"]) expect(alone.body).not.toHaveProperty(key);
    expect((await ask("GET", "/settings?repo=web")).status).toBe(404);
    expect(existsSync(host.projectFile)).toBe(false);
    expect((await ask("GET", "/repos")).body.cap).toBeNull();
    for (const max of [0, 1.5, "6", undefined]) expect((await ask("POST", "/repos", { action: "cap", max })).status, String(max)).toBe(400);
    expect((await ask("POST", "/repos", { action: "cap", max: 6 })).status).toBe(200);
    expect((await ask("GET", "/repos")).body).toMatchObject({ cap: 6, repos: [{ home: true }] });
    expect((await ask("POST", "/repos", { action: "cap", max: null })).status).toBe(200);
    expect((await ask("GET", "/repos")).body.cap).toBeNull();
    expect(file()).not.toHaveProperty("maxOpenPullRequests");

    expect((await ask("POST", "/repos", { action: "add", path: host.web, key: "web" })).status).toBe(200);
    const defaults = await ask("GET", "/setup/defaults?repo=web");
    await ask("POST", "/setup?repo=web", { config: defaults.body.config, acknowledgeNoRequiredChecks: true });
    host.mergeSetup();
    host.git(host.web, "pull", "-q", "origin", "main");
    await vi.waitFor(async () => expect((await ask("GET", "/repos")).body.repos[1].setup.status).toBe("ready"), { timeout: 60_000, interval: 500 });

    // The cap, with several.
    expect((await ask("POST", "/repos", { action: "cap", max: 3 })).status).toBe(200);
    expect([(await ask("GET", "/repos")).body.cap, file().maxOpenPullRequests]).toEqual([3, 3]);
    // Beside it is the count the loops go by, on the backlog's read and on the overview's.
    for (const path of ["/frontier", "/loops"]) {
      const cap = async () => {
        const { body } = await ask("GET", path);
        return (path === "/frontier" ? body : body.frontier)?.view?.cap ?? body;
      };
      await vi.waitFor(async () => expect(await cap()).toEqual({ max: 3, open: 0, pulls: 0, claims: 0 }), { timeout: 20_000, interval: 500 });
    }

    // Each repository's own config.
    const [home, web] = [await ask("GET", "/settings"), await ask("GET", "/settings?repo=web")];
    const listed = [{ home: true }, { key: "web", home: false }];
    expect(home.body).toMatchObject({ config: { repo: "example-org/acme-api" }, repos: listed });
    expect(web.body).toMatchObject({ repo: "web", checkout: { path: host.web }, config: { repo: "example-org/acme-web" }, repos: listed });
    expect((await ask("GET", "/settings?repo=docs")).body).toMatchObject({ error: "UnknownRepository" });

    // Its gates are changed by a pull request there, and nowhere else.
    const before = [branches(host.api), branches(host.web)];
    const proposed = await ask("POST", "/settings/project?repo=web", { gates: [{ name: "check", command: "true" }] });
    expect(proposed.body, JSON.stringify(proposed.body)).toMatchObject({ outcome: "proposed", pr: { url: expect.stringContaining("example-org/acme-web") } });
    expect(branches(host.api)).toEqual(before[0]);
    const opened = branches(host.web).filter((branch) => !before[1]!.includes(branch));
    expect(opened).toHaveLength(1);
    host.git(host.web, "fetch", "-q", "origin", opened[0]!);
    expect(JSON.parse(host.git(host.web, "show", "FETCH_HEAD:.ralph/config.json")).gates).toEqual({ check: "true" });

    // The tracker is the project's: saved in its file, with nothing to merge in either.
    const heads = [branches(host.api), branches(host.web)];
    const saved = await ask("POST", "/settings/connector?repo=web", { tracker: { kind: "local", states: { claimed: "Building" } } });
    expect(saved.body, JSON.stringify(saved.body)).toMatchObject({ outcome: "saved" });
    expect(file().tracker).toMatchObject({ kind: "local", key: "ACM", states: { claimed: "Building" } });
    expect([branches(host.api), branches(host.web)]).toEqual(heads);
  });

  it("run a gate in the repository it is asked for, and stop only that one", async () => {
    const web = await ask("GET", "/settings?repo=web");
    const gate = web.body.config.gates[0].name as string;
    rmSync(join(host.web, "node_modules"), { recursive: true, force: true });
    const started = await ask("POST", "/settings/gates/run?repo=web", { gate });
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    expect((await ask("GET", "/settings/gates/run?repo=web")).body.run).toMatchObject({ gate });
    expect((await ask("GET", "/settings/gates/run")).body.run).toBeNull();
    expect((await ask("POST", "/settings/gates/stop")).body.stopped).not.toBe(true);
    await ask("POST", "/settings/gates/stop?repo=web");
    await vi.waitFor(async () => expect((await ask("GET", "/settings/gates/run?repo=web")).body.run.state).not.toBe("running"), { timeout: 30_000 });
  });
});
