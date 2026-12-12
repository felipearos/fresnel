// @vitest-environment node
/**
 * The Settings page's two local-only reads through the composed local server
 * (`createHandler`): `GET /api/settings/suggestions` and
 * `GET /api/settings/worktrees/check`.
 * Which checkout and project id each picks, and how each degrades, over fake
 * adapters and registries, so nothing spawns.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { AgentsDeps } from "./agents";
import { parseAgentConfig } from "./agents-adapter";
import type { RalphAdapter } from "./adapter";
import type { SettingsSuggestionsView, WorktreesFolderCheck } from "./contracts";
import { localWorld } from "./local-world";
import { dispatchRoute } from "./route-table";
import { createHandler, type HandlerOptions } from "./server";
import type { SettingsGroupDeps } from "./settings-group";

const SETTINGS_SUGGESTIONS_PATH = "/api/settings/suggestions";
const SETTINGS_WORKTREES_CHECK_PATH = "/api/settings/worktrees/check";

const scratch: string[] = [];
afterAll(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
const dir = (files: Record<string, string> = {}): string => {
  const at = mkdtempSync(join(tmpdir(), "settings-reads-routes-"));
  scratch.push(at);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(at, name), text);
  return at;
};

const CONFIG = { status: 0, stdout: JSON.stringify({ repo: "example-org/acme-app", owner: "example-org", baseBranch: "main", loops: ["nova"] }), stderr: "" };

/** An agents adapter recording where it was asked to read. */
function fakeAgents(root: string, asked: { config: (string | undefined)[]; env: (string | undefined)[] }, staying: { ok: true; value: number } | { ok: false; why: string } = { ok: true, value: 1 }) {
  return (): AgentsDeps =>
    ({
      agents: {
        root,
        project: "adapter-id",
        readConfig: async (options: { at?: string } = {}) => {
          asked.config.push(options.at);
          return parseAgentConfig(CONFIG);
        },
        reportedChecks: async () => ({ ok: true, value: [] }),
        untrackedEnvFiles: async (at?: string) => {
          asked.env.push(at);
          return { ok: true, value: [] };
        },
        worktreesInFolder: async () => staying,
      },
    }) as unknown as AgentsDeps;
}

const ADAPTER = { read: async () => Promise.reject(new Error("not in this test")) } as unknown as RalphAdapter;

/** The composed local server over one project registered at `path` as `id`. */
const server = (options: { agents: () => AgentsDeps; path: string; id?: string; registry?: unknown }) =>
  createHandler({
    projects: () => [{ project: { id: options.id ?? "acme", path: options.path, addedAt: "2026-10-01T00:00:00.000Z", source: "local" }, adapter: ADAPTER }],
    shell: "<html>shell</html>",
    agents: options.agents,
    ...(options.registry === undefined ? {} : { registry: options.registry as HandlerOptions["registry"] }),
  });

const get = (local: (request: Request) => Promise<Response>, path: string, query = ""): Promise<Response> => local(new Request(`http://127.0.0.1${path}${query}`));

/**
 * The Settings group alone, through the registry's dispatcher: for the
 * fallbacks the composed server never reaches, since it always hands the
 * group the project's registry entry.
 */
const dispatched = async (path: string, query: string, settings: SettingsGroupDeps): Promise<{ status: number; body: unknown }> => {
  const answer = await dispatchRoute(localWorld({ settings }), {
    method: "GET",
    unscopedPath: path,
    scope: "project",
    search: new URLSearchParams(query),
    context: { request: new Request(`http://127.0.0.1${path}${query}`) },
  });
  if (answer.kind !== "answer") throw new Error(`${path} answered ${answer.kind}`);
  return { status: answer.status, body: answer.body };
};

describe("GET /api/settings/suggestions", () => {
  it("reads the registered checkout, not the adapter's root, when the project is registered", async () => {
    const registered = dir({ "pnpm-lock.yaml": "", "package.json": JSON.stringify({ scripts: { lint: "eslint ." } }) });
    const asked = { config: [] as (string | undefined)[], env: [] as (string | undefined)[] };
    const response = await get(server({ agents: fakeAgents(dir(), asked), path: registered }), SETTINGS_SUGGESTIONS_PATH);
    expect(response.status).toBe(200);
    expect((await response.json()) as SettingsSuggestionsView).toMatchObject({ packageManager: "pnpm", gates: [{ name: "lint", command: "pnpm run lint" }] });
    expect(asked).toEqual({ config: [registered], env: [registered] });
  });

  it("falls back to the adapter's root with no registry entry", async () => {
    // Through the group: the composed server always hands a registry entry over.
    const root = dir({ "bun.lock": "" });
    const asked = { config: [] as (string | undefined)[], env: [] as (string | undefined)[] };
    const { body } = await dispatched(SETTINGS_SUGGESTIONS_PATH, "", { agents: fakeAgents(root, asked) });
    expect((body as SettingsSuggestionsView).packageManager).toBe("bun");
    expect(asked).toEqual({ config: [root], env: [root] });
  });

  it("answers GET only", async () => {
    const local = server({ agents: fakeAgents(dir(), { config: [], env: [] }), path: dir() });
    const response = await local(
      new Request(`http://127.0.0.1${SETTINGS_SUGGESTIONS_PATH}`, { method: "POST", headers: { "sec-fetch-site": "same-origin", "content-type": "application/json" }, body: "{}" }),
    );
    expect(response.status).toBe(405);
  });
});

describe("GET /api/settings/worktrees/check", () => {
  const registry = (answer: () => { problem: string | null; willCreate: boolean }, ids: string[] = []) => ({
    setWorktrees: () => ({}),
    checkWorktrees: (id: string) => {
      ids.push(id);
      return answer();
    },
  });

  it("checks for the registered project's id, then the route's project, then the adapter's", async () => {
    const agents = fakeAgents(dir(), { config: [], env: [] });
    // The registered id through the composed server, which always hands its entry over.
    const served: string[] = [];
    await get(server({ agents, path: "/srv/p", id: "registered-id", registry: registry(() => ({ problem: null, willCreate: false }), served) }), SETTINGS_WORKTREES_CHECK_PATH, "?folder=%2Fsrv%2Fa");
    expect(served).toEqual(["registered-id"]);
    // The fallbacks through the group, which the composed server never reaches.
    const ids: string[] = [];
    const ok = registry(() => ({ problem: null, willCreate: false }), ids);
    await dispatched(SETTINGS_WORKTREES_CHECK_PATH, "?folder=%2Fsrv%2Fa", { agents, registry: ok, registered: { id: "registered-id", path: "/srv/p", addedAt: null }, project: "route-id" });
    await dispatched(SETTINGS_WORKTREES_CHECK_PATH, "?folder=%2Fsrv%2Fa", { agents, registry: ok, project: "route-id" });
    await dispatched(SETTINGS_WORKTREES_CHECK_PATH, "?folder=%2Fsrv%2Fa", { agents, registry: ok });
    expect(ids).toEqual(["registered-id", "route-id", "adapter-id"]);
  });

  it("refuses a request with no folder, or an empty one, as a 400", async () => {
    const local = server({ agents: fakeAgents(dir(), { config: [], env: [] }), path: dir(), registry: registry(() => ({ problem: null, willCreate: false })) });
    expect((await get(local, SETTINGS_WORKTREES_CHECK_PATH)).status).toBe(400);
    expect((await get(local, SETTINGS_WORKTREES_CHECK_PATH, "?folder=")).status).toBe(400);
  });

  it("answers staying null when the worktrees cannot be listed", async () => {
    const agents = fakeAgents(dir(), { config: [], env: [] }, { ok: false, why: "git worktree list failed" });
    const local = server({ agents, path: dir(), registry: registry(() => ({ problem: null, willCreate: true })) });
    const response = await get(local, SETTINGS_WORKTREES_CHECK_PATH, "?folder=%2Fsrv%2Fa");
    expect((await response.json()) as WorktreesFolderCheck).toEqual({ folder: "/srv/a", problem: null, willCreate: true, staying: null });
  });

  it("answers a registry that cannot be read as the check's problem, not a 500", async () => {
    const broken = registry(() => {
      throw new Error("projects.json is not a list of projects");
    });
    const response = await get(server({ agents: fakeAgents(dir(), { config: [], env: [] }), path: dir(), registry: broken }), SETTINGS_WORKTREES_CHECK_PATH, "?folder=%2Fsrv%2Fa");
    expect(response.status).toBe(200);
    expect((await response.json()) as WorktreesFolderCheck).toMatchObject({
      problem: "the project registry could not be read: projects.json is not a list of projects",
      willCreate: false,
    });
  });

  it("is not served without a registry to check against", async () => {
    // The single-project shorthand hands the group no registry, and a read nothing serves is the generic 404.
    const local = createHandler({ adapter: ADAPTER, shell: "<html>shell</html>", agents: fakeAgents(dir(), { config: [], env: [] }) });
    const response = await get(local, SETTINGS_WORKTREES_CHECK_PATH, "?folder=%2Fa");
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not found" });
  });
});
