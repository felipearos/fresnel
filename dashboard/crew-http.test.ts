// @vitest-environment node
/**
 * The crew of a project of two repositories (#927), over the real server: real
 * clones and worktrees, the real harness CLIs, with `gh` alone stood in for.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { Dashboard } from "./contracts";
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
    // No reconciler: nothing here may start a loop.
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
  const response = await fetch(`${origin}${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) });
  return { status: response.status, body: (await response.json()) as Record<string, any> };
};
const P = "/api/p/acme-api";
const rows = async () => ((await ask("GET", `${P}/dashboard`)).body as unknown as Dashboard).loops;
const loopNameIn = (worktree: string): string | null => {
  const file = join(worktree, ".ralph", "loop-name");
  return existsSync(file) ? readFileSync(file, "utf8").trim() : null;
};
const worktreesOf = (root: string): string[] =>
  host.git(root, "worktree", "list", "--porcelain").split("\n").flatMap((line) => (line.startsWith("worktree ") ? [line.slice(9)] : [])).slice(1);

describe("the crew of a project of two repositories", () => {
  beforeAll(async () => {
    host = reposHost(fileScratchDir("ralph-crew-http-"));
    origin = await startServer();
    expect((await ask("POST", "/api/projects", { source: "local", path: host.api })).status).toBe(201);
  });
  afterAll(() => {
    server?.kill("SIGKILL");
  });

  it("is one row an agent, with a worktree in each, and goes only when none of them runs", async () => {
    // One repository: the row and the folder are what they always were.
    expect((await rows()).map(({ loop, supervisors }) => [loop, supervisors])).toEqual([["ralph", undefined], ["rafa", undefined]]);
    const first = await ask("POST", `${P}/agents/checkout`, { name: "ralph" });
    expect(first.body, JSON.stringify(first.body)).toMatchObject({ outcome: "created" });
    expect(first.body).not.toHaveProperty("repos");
    const [ralphAtHome] = worktreesOf(host.api);
    expect(loopNameIn(ralphAtHome!)).toBe("ralph");
    const folder = join(ralphAtHome!, "..");

    // The second one joins. Its agents wait for its config, and are told so.
    expect((await ask("POST", `${P}/repos`, { action: "add", path: host.web, key: "web", homeKey: "api" })).status).toBe(200);
    expect((await ask("POST", `${P}/agents/checkout`, { name: "ralph" })).body).toMatchObject({ outcome: "refused", why: expect.stringContaining("web is not set up yet") });
    const defaults = await ask("GET", `${P}/setup/defaults?repo=web`);
    await ask("POST", `${P}/setup?repo=web`, { config: defaults.body.config, acknowledgeNoRequiredChecks: true });
    host.mergeSetup();
    await vi.waitFor(async () => expect((await ask("GET", `${P}/repos`)).body.repos[1].setup.status).toBe("ready"), { timeout: 60_000, interval: 500 });

    // An agent from before gets the one it lacks; its folder at home stays where it was.
    const second = await ask("POST", `${P}/agents/checkout`, { name: "ralph" });
    expect(second.body, JSON.stringify(second.body)).toMatchObject({ outcome: "created", repos: [{ repo: "web", ok: true }] });
    expect(worktreesOf(host.api)).toEqual([ralphAtHome]);
    expect(worktreesOf(host.web)).toEqual([join(folder, "web", "ralph-loop")]);

    // A new one gets both, is on the roster with no pull request, and is one row.
    const added = await ask("POST", `${P}/agents`, { name: "nova", role: "coder" });
    expect(added.body, JSON.stringify(added.body)).toMatchObject({ outcome: "added", pr: null, repos: [{ repo: "api", ok: true }, { repo: "web", ok: true }] });
    const novas = [join(folder, "nova-loop"), join(folder, "web", "nova-loop")];
    expect(novas.map(loopNameIn)).toEqual(["nova", "nova"]);
    expect(added.body.labels).toBeNull();
    expect(host.labelsMade().filter((line) => line.includes("nova-wip")).map((line) => line.split("--repo ")[1]).sort()).toEqual(["example-org/acme-api", "example-org/acme-web"]);
    const listed = await vi.waitFor(async () => {
      const found = await rows();
      expect(found.map(({ loop }) => loop)).toEqual(["ralph", "rafa", "nova"]);
      return found;
    }, { timeout: 30_000 });
    expect(listed[2]).toMatchObject({ present: true, supervisors: [{ repo: "api", worktree: novas[0], supervisor: "dead" }, { repo: "web", worktree: novas[1], supervisor: "dead" }] });
    expect(listed[1]).toMatchObject({ present: false, supervisors: [{ repo: "api", supervisor: "none" }, { repo: "web", supervisor: "none" }] });

    // Its supervisor in the second repository keeps the agent and the project.
    const loop = host.runLoopInWeb(novas[1]);
    const ended = new Promise((resolve) => loop.on("exit", resolve));
    try {
      await vi.waitFor(async () => expect((await rows())[2]!.supervisors?.map(({ supervisor }) => supervisor)).toEqual(["dead", "alive"]), { timeout: 30_000 });
      expect((await ask("POST", `${P}/agents/delete`, { name: "nova", confirm: true })).body).toMatchObject({ outcome: "refused", why: expect.stringContaining("web") });
      expect((await ask("POST", "/api/projects/remove", { project: "acme-api", confirm: true })).body).toMatchObject({ outcome: "refused", why: expect.stringContaining("in web") });
      expect(novas.map((path) => existsSync(path))).toEqual([true, true]);
    } finally {
      loop.kill("SIGKILL");
      await ended;
    }

    const deleted = await ask("POST", `${P}/agents/delete`, { name: "nova", confirm: true });
    expect(deleted.body, JSON.stringify(deleted.body)).toMatchObject({ outcome: "deleted", pr: null, repos: [{ repo: "api", ok: true }, { repo: "web", ok: true }] });
    expect(novas.map((path) => existsSync(path))).toEqual([false, false]);
    await vi.waitFor(async () => expect((await rows()).map(({ loop: name }) => name)).toEqual(["ralph", "rafa"]), { timeout: 30_000 });
    expect((await ask("POST", "/api/projects/remove", { project: "acme-api", confirm: true })).body).toMatchObject({ outcome: "removed" });
  });
});
