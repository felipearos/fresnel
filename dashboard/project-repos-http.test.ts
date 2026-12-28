// @vitest-environment node
/**
 * A project's repositories over the real handler (#926): real clones, the real
 * registry and the real `projects/projects.ts`, with `gh` alone stood in for.
 * Every assertion is on what crosses the surface, or on the files it left.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { bunPath } from "./fixtures";
import { createHarness } from "./cli-read";
import { createProcessExecutor } from "./executor";
import { createOnboarding } from "./onboarding";
import { createOnboardingAdapter } from "./onboarding-adapter";
import { createProjectReposAdapter } from "./project-repos-adapter";
import { createProjectRegistry } from "./projects";
import { createHandler, type ProjectScope } from "./server";
import { reposHost } from "../test-support/repos-host";
import { scratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";

subprocessSuite("runs git, bun projects/projects.ts and the project-config CLI");

const HARNESS = join(__dirname, "..");

function machine() {
  const host = reposHost(scratchDir("ralph-project-repos-"));
  // The dashboard reads the project files itself, out of its own config home.
  vi.stubEnv("XDG_CONFIG_HOME", host.env.XDG_CONFIG_HOME!);
  const registry = createProjectRegistry({ file: host.registryFile, seed: [], override: null });
  const exec = createProcessExecutor();
  const harness = createHarness({ cliDir: HARNESS, bunPath: bunPath(), env: host.env, exec });
  const repos = (root: string) => createProjectReposAdapter({ harness, root });
  const onboarding = createOnboarding({
    adapter: createOnboardingAdapter({ cliDir: HARNESS, harness: HARNESS, home: host.home, bunPath: bunPath(), env: host.env, exec }),
    registry,
    statusTtlMs: 0,
    nameProject: async (project, name) => {
      const answer = await repos(project.path).run({ action: "rename", name });
      return answer.ok ? null : JSON.stringify(answer);
    },
  });
  const handler = createHandler({
    projects: (): ProjectScope[] =>
      registry.list().map(({ roots: _roots, ...project }) => ({
        project,
        adapter: { read: () => Promise.reject(new Error("no runtime read in this test")) },
        projectRepos: repos(project.path),
      })),
    shell: "<html>shell</html>",
    onboarding,
  });
  const ask = async (method: string, path: string, body?: unknown) => {
    const response = await handler(
      new Request(`http://127.0.0.1${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) }),
    );
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  const add = (path: string, name?: string) => ask("POST", "/api/projects", { source: "local", path, ...(name === undefined ? {} : { name }) });
  const change = (body: Record<string, unknown>) => ask("POST", "/api/p/acme-api/repos", body);
  const list = async () => (await ask("GET", "/api/p/acme-api/repos")).body as { name: string | null; repos: Record<string, any>[] };
  const markers = () => [host.api, host.web].map((root) => existsSync(join(root, ".git", "ralph-project.json")));
  return { ...host, registry, ask, add, change, list, markers };
}

describe("a project of one repository", () => {
  it("is added as it always was: the same row, and no file beside it", async () => {
    const m = machine();
    const added = await m.add(m.api);
    expect(added).toMatchObject({ status: 201, body: { project: { id: "acme-api", path: m.api, source: "local" }, status: "ready" } });
    expect(Object.keys(added.body)).toEqual(["project", "status"]);
    const rows = JSON.parse(readFileSync(m.registryFile, "utf8")) as Record<string, unknown>[];
    expect(rows).toEqual([{ id: "acme-api", path: m.api, addedAt: expect.any(String), source: "local" }]);
    expect([existsSync(m.projectFile), m.markers()]).toEqual([false, [false, false]]);

    expect(await m.list()).toEqual({
      name: null,
      cap: null,
      repos: [{ key: null, slug: "example-org/acme-api", label: null, path: m.api, home: true, setup: { project: "acme-api", status: "ready", baseBranch: expect.any(String), pr: null }, problem: null }],
    });
    // Looking at what a second repository would change makes none either.
    await m.change({ action: "add", path: m.web, dryRun: true });
    expect([existsSync(m.projectFile), m.markers(), m.labels()]).toEqual([false, [false, false], { 1: ["ready-for-agent"], 2: ["ready-for-agent"] }]);
  });

  it("has a file once it is given a name, with its id and its row as they would have been", async () => {
    const m = machine();
    const added = await m.add(m.api, "Acme");
    expect(added).toMatchObject({ status: 201, body: { project: { id: "acme-api", name: "Acme" }, status: "ready" } });
    expect(JSON.parse(readFileSync(m.projectFile, "utf8"))).toMatchObject({ id: "acme-api", name: "Acme" });
    expect(m.registry.list()).toMatchObject([{ id: "acme-api", path: m.api }]);
    expect(await m.list()).toMatchObject({ name: "Acme", repos: [{ home: true }] });
    expect((await m.change({ action: "rename", name: "Acme shop" })).status).toBe(200);
    expect((await m.list()).name).toBe("Acme shop");
  });
});

describe("a second repository", () => {
  it("joins before it is set up, is set up by its own pull request, and leaves again", async () => {
    const m = machine();
    await m.add(m.api);
    const second = { action: "add", path: "~/acme-web", key: "web", homeKey: "api" };
    const plan = await m.change({ ...second, dryRun: true });
    expect(plan.status, JSON.stringify(plan.body)).toBe(200);
    expect(plan.body).toMatchObject({ dryRun: true, notes: [expect.stringContaining("is not set up yet")], repos: [{ key: "api", label: "repo:api" }, { key: "web", label: "repo:web" }] });
    const made = await m.change(second);
    expect(made.body.steps).toEqual(plan.body.steps);
    expect(m.labels()).toEqual({ 1: ["ready-for-agent", "repo:api"], 2: ["ready-for-agent", "repo:api"] });
    expect((await m.list()).repos).toMatchObject([
      { key: "api", home: true, setup: { status: "ready" } },
      { key: "web", slug: "example-org/acme-web", label: "repo:web", home: false, setup: { status: "needs-setup" } },
    ]);

    // One project, so the other's folder is neither offered nor taken as a project of its own.
    expect((await m.add(m.web)).body).toMatchObject({ error: "AlreadyRegistered" });
    expect((await m.ask("GET", "/api/projects/sources")).body.checkouts).toContainEqual({ path: m.web, registered: "acme-api" });

    const defaults = await m.ask("GET", "/api/p/acme-api/setup/defaults?repo=web");
    expect(defaults.body.config).toMatchObject({ repo: "example-org/acme-web", loops: ["ralph", "rafa"] });
    expect((await m.ask("GET", "/api/p/acme-api/setup/defaults?repo=docs")).body.error).toBe("UnknownRepository");
    const submitted = await m.ask("POST", "/api/p/acme-api/setup?repo=web", { config: defaults.body.config, acknowledgeNoRequiredChecks: true });
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
    expect(m.setupConfig()).toMatchObject({ repo: "example-org/acme-web" });
    expect(m.git(m.api, "ls-remote", "--heads", "origin").split("\n")).toHaveLength(1);
    expect((await m.list()).repos[1]!.setup).toMatchObject({ status: "setup-pending", pr: { number: 7 } });
    m.mergeSetup();
    expect((await m.list()).repos[1]!.setup).toMatchObject({ status: "ready" });

    expect((await m.change({ action: "route", ticket: 2, repo: "web" })).status).toBe(200);
    expect(m.labels()[2]!.sort()).toEqual(["ready-for-agent", "repo:web"]);
    // A ticket is sent there, so it may not go; then it may.
    expect(await m.change({ action: "remove", key: "web" })).toMatchObject({ status: 409, body: { error: "ProjectRefused", message: expect.stringContaining("repo:web") } });
    await m.change({ action: "route", ticket: 2, repo: "api" });
    expect((await m.change({ action: "remove", key: "web" })).status).toBe(200);
    expect([(await m.list()).repos.length, m.markers()[1]]).toEqual([1, false]);
  });

  it("is not removed while its agent runs, in the harness's words and naming it", async () => {
    const m = machine();
    await m.add(m.api);
    await m.change({ action: "add", path: m.web, key: "web" });
    const loop = m.runLoopInWeb();
    try {
      const why = expect.stringContaining(`is running in ${m.web}: stop it first`);
      await vi.waitFor(async () => expect(await m.change({ action: "remove", key: "web", dryRun: true })).toMatchObject({ status: 409, body: { message: why } }), { timeout: 20_000 });
      expect((await m.change({ action: "remove", key: "web" })).status).toBe(409);
      expect((await m.list()).repos).toHaveLength(2);
    } finally {
      loop.kill("SIGKILL");
    }
  });

  it("can be cloned from GitHub first, and that alone adds nothing", async () => {
    const m = machine();
    await m.add(m.api);
    const cloned = await m.ask("POST", "/api/p/acme-api/repos/clone", { repo: "example-org/acme-web", parent: "~/more" });
    expect(cloned.status).toBe(422);
    const parent = m.home + "/work";
    m.git(m.home, "init", "-q", parent);
    const kept = await m.ask("POST", "/api/p/acme-api/repos/clone", { repo: "example-org/acme-web", parent });
    expect(kept.body).toEqual({ path: join(parent, "acme-web") });
    expect([m.registry.list().length, (await m.list()).repos.length]).toEqual([1, 1]);
  });

  it("refuses a body it cannot read, and a folder that is no repository, before the harness is asked", async () => {
    const m = machine();
    await m.add(m.api);
    for (const body of [{}, { action: "cap" }, { action: "add" }, { action: "rename", name: " " }, { action: "route", ticket: "1", repo: "web" }, { action: "remove", key: "web", dryRun: "yes" }]) {
      expect((await m.change(body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await m.change({ action: "add", path: "acme-web" })).body.error).toBe("RelativePath");
    expect((await m.change({ action: "add", path: m.home })).body.error).toBe("NotAGitRepository");
    expect((await m.ask("POST", "/api/p/acme-api/repos/clone", { repo: "" })).status).toBe(400);
  });
});
