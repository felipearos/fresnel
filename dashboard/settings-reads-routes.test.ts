// @vitest-environment node
/**
 * The Settings page's two local-only reads through `handleAgentRoute`:
 * `GET /api/settings/suggestions` and `GET /api/settings/worktrees/check`.
 * Which checkout and project id each picks, and how each degrades, over fake
 * adapters and registries, so nothing spawns.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { AgentsDeps } from "./agents";
import { parseAgentConfig } from "./agents-adapter";
import { handleAgentRoute, SETTINGS_SUGGESTIONS_PATH, SETTINGS_WORKTREES_CHECK_PATH, type AgentRouteOptions } from "./agents-routes";
import type { SettingsSuggestionsView, WorktreesFolderCheck } from "./contracts";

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

const get = async (path: string, query: string, options: AgentRouteOptions): Promise<Response> => {
  const response = await handleAgentRoute(new Request(`http://127.0.0.1${path}${query}`), path, options);
  if (response === null) throw new Error(`${path} not served`);
  return response;
};

describe("GET /api/settings/suggestions", () => {
  it("reads the registered checkout, not the adapter's root, when the project is registered", async () => {
    const registered = dir({ "pnpm-lock.yaml": "", "package.json": JSON.stringify({ scripts: { lint: "eslint ." } }) });
    const asked = { config: [] as (string | undefined)[], env: [] as (string | undefined)[] };
    const response = await get(SETTINGS_SUGGESTIONS_PATH, "", {
      agents: fakeAgents(dir(), asked),
      registered: { id: "acme", path: registered, addedAt: null },
    });
    expect(response.status).toBe(200);
    expect((await response.json()) as SettingsSuggestionsView).toMatchObject({ packageManager: "pnpm", gates: [{ name: "lint", command: "pnpm run lint" }] });
    expect(asked).toEqual({ config: [registered], env: [registered] });
  });

  it("falls back to the adapter's root with no registry entry", async () => {
    const root = dir({ "bun.lock": "" });
    const asked = { config: [] as (string | undefined)[], env: [] as (string | undefined)[] };
    const response = await get(SETTINGS_SUGGESTIONS_PATH, "", { agents: fakeAgents(root, asked) });
    expect(((await response.json()) as SettingsSuggestionsView).packageManager).toBe("bun");
    expect(asked).toEqual({ config: [root], env: [root] });
  });

  it("answers GET only", async () => {
    const response = await handleAgentRoute(new Request(`http://127.0.0.1${SETTINGS_SUGGESTIONS_PATH}`, { method: "POST", body: "{}" }), SETTINGS_SUGGESTIONS_PATH, {
      agents: fakeAgents(dir(), { config: [], env: [] }),
    });
    expect(response?.status).toBe(405);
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
    const ids: string[] = [];
    const ok = registry(() => ({ problem: null, willCreate: false }), ids);
    const agents = fakeAgents(dir(), { config: [], env: [] });
    await get(SETTINGS_WORKTREES_CHECK_PATH, "?folder=%2Fsrv%2Fa", { agents, registry: ok, registered: { id: "registered-id", path: "/srv/p", addedAt: null }, project: "route-id" });
    await get(SETTINGS_WORKTREES_CHECK_PATH, "?folder=%2Fsrv%2Fa", { agents, registry: ok, project: "route-id" });
    await get(SETTINGS_WORKTREES_CHECK_PATH, "?folder=%2Fsrv%2Fa", { agents, registry: ok });
    expect(ids).toEqual(["registered-id", "route-id", "adapter-id"]);
  });

  it("refuses a request with no folder, or an empty one, as a 400", async () => {
    const agents = fakeAgents(dir(), { config: [], env: [] });
    const ok = registry(() => ({ problem: null, willCreate: false }));
    expect((await get(SETTINGS_WORKTREES_CHECK_PATH, "", { agents, registry: ok })).status).toBe(400);
    expect((await get(SETTINGS_WORKTREES_CHECK_PATH, "?folder=", { agents, registry: ok })).status).toBe(400);
  });

  it("answers staying null when the worktrees cannot be listed", async () => {
    const agents = fakeAgents(dir(), { config: [], env: [] }, { ok: false, why: "git worktree list failed" });
    const response = await get(SETTINGS_WORKTREES_CHECK_PATH, "?folder=%2Fsrv%2Fa", { agents, registry: registry(() => ({ problem: null, willCreate: true })) });
    expect((await response.json()) as WorktreesFolderCheck).toEqual({ folder: "/srv/a", problem: null, willCreate: true, staying: null });
  });

  it("answers a registry that cannot be read as the check's problem, not a 500", async () => {
    const broken = registry(() => {
      throw new Error("projects.json is not a list of projects");
    });
    const response = await get(SETTINGS_WORKTREES_CHECK_PATH, "?folder=%2Fsrv%2Fa", { agents: fakeAgents(dir(), { config: [], env: [] }), registry: broken });
    expect(response.status).toBe(200);
    expect((await response.json()) as WorktreesFolderCheck).toMatchObject({
      problem: "the project registry could not be read: projects.json is not a list of projects",
      willCreate: false,
    });
  });

  it("is not served without a registry to check against", async () => {
    const response = await handleAgentRoute(new Request(`http://127.0.0.1${SETTINGS_WORKTREES_CHECK_PATH}?folder=%2Fa`), SETTINGS_WORKTREES_CHECK_PATH, {
      agents: fakeAgents(dir(), { config: [], env: [] }),
    });
    expect(response).toBeNull();
  });
});
