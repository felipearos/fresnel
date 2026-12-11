/**
 * The Agents roster group (#359) through the composed handler: the readiness
 * gate still answers a new agent's start before the registry does, project
 * removal is skipped without the agents adapter or the registry as it was
 * before the move, and a refusal's message survives the registry. Every
 * dependency is an in-memory fake that fails the test if it is reached, so
 * nothing here spawns a process.
 */
import { describe, expect, it, vi } from "vitest";
import type { AgentsDeps, ProjectRegistryWrite } from "./agents";
import type { Onboarding } from "./onboarding";
import { coderRoster, type ProjectSetupView } from "./contracts";
import { createHandler, type HandlerOptions } from "./server";

const PROJECT = { id: "widget", path: "/nowhere", addedAt: "2026-09-23T00:00:00.000Z", source: "local" as const };

/** Any call on it is a test failure: the request should never have reached it. */
const unreachable = <T extends object>(what: string): T =>
  new Proxy({} as T, {
    get: (_target, key) => {
      if (key === "then") return undefined;
      return () => {
        throw new Error(`${what}.${String(key)} reached`);
      };
    },
  });

/** Onboarding that says the project still needs setup, and nothing else. */
const notSetUp = (): Onboarding => {
  const view: ProjectSetupView = { project: PROJECT.id, status: "needs-setup", baseBranch: "main", pr: null };
  return new Proxy({} as Onboarding, {
    get: (_target, key) => {
      if (key === "then") return undefined;
      if (key === "status") return async () => view;
      return () => {
        throw new Error(`onboarding.${String(key)} reached`);
      };
    },
  });
};

const registryFake = () => {
  const remove = vi.fn((_id: string) => true);
  const registry: ProjectRegistryWrite = {
    readOnly: false,
    remove,
    setWorktrees: () => {
      throw new Error("setWorktrees reached");
    },
    checkWorktrees: () => {
      throw new Error("checkWorktrees reached");
    },
  };
  return { registry, remove };
};

const handlerWith = (options: Partial<HandlerOptions>) =>
  createHandler({
    shell: "",
    projects: () => [
      {
        project: PROJECT,
        adapter: { read: async () => ({ roster: coderRoster("ralph"), loops: [], reconciliation: { orphaned: [], prunable: [] } }) },
      },
    ],
    ...options,
  });

const post = (path: string, body: unknown): Request =>
  new Request(`http://127.0.0.1${path}`, { method: "POST", body: JSON.stringify(body) });

describe("a new agent's start on a project that is not set up", () => {
  it("is refused as a roster loop's start is, and starts nothing", async () => {
    const lifecycle = vi.fn(() => {
      throw new Error("lifecycle reached");
    });
    const agents = vi.fn((): AgentsDeps => ({ agents: unreachable<AgentsDeps["agents"]>("agents") }));
    const handler = handlerWith({ onboarding: notSetUp(), lifecycle, agents });

    const loop = await handler(post("/api/p/widget/start", { loop: "ralph" }));
    const agent = await handler(post("/api/p/widget/agents/start", { name: "vera" }));

    expect(loop.status).toBe(409);
    expect(agent.status).toBe(loop.status);
    const loopBody = (await loop.json()) as { error: string; status: string };
    const agentBody = (await agent.json()) as { error: string; status: string };
    expect(loopBody).toMatchObject({ error: "ProjectNotReady", status: "needs-setup" });
    expect(agentBody).toMatchObject({ error: loopBody.error, status: loopBody.status });
    expect(lifecycle).not.toHaveBeenCalled();
    expect(agents).not.toHaveBeenCalled();
  });
});

describe("POST /api/projects/remove", () => {
  const removal = post("/api/projects/remove", { project: PROJECT.id, confirm: true });

  /** What the chain's tail answers a top-level POST nothing serves: a 405. */
  const tail = async () => {
    const response = await handlerWith({})(post("/api/projects/nothing-here", {}));
    return { status: response.status, body: await response.text() };
  };

  it("is skipped without the agents adapter, as before the registry", async () => {
    const { registry, remove } = registryFake();
    const response = await handlerWith({ registry })(removal);
    const expected = await tail();
    // The tail: a POST nothing serves there is a 405, never a removal.
    expect(response.status).toBe(405);
    expect(response.status).toBe(expected.status);
    expect(await response.text()).toBe(expected.body);
    expect(remove).not.toHaveBeenCalled();
  });

  it("is skipped without the project registry, as before the registry", async () => {
    const agents = vi.fn((): AgentsDeps => ({ agents: unreachable<AgentsDeps["agents"]>("agents") }));
    const response = await handlerWith({ agents })(removal);
    const expected = await tail();
    // The tail: a POST nothing serves there is a 405, never a removal.
    expect(response.status).toBe(405);
    expect(response.status).toBe(expected.status);
    expect(await response.text()).toBe(expected.body);
    expect(agents).not.toHaveBeenCalled();
  });

  it("answers a remove without confirm as 400 ConfirmationRequired with its message", async () => {
    const { registry, remove } = registryFake();
    const agents = vi.fn((): AgentsDeps => ({ agents: unreachable<AgentsDeps["agents"]>("agents") }));
    const response = await handlerWith({ agents, registry })(post("/api/projects/remove", { project: PROJECT.id }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "ConfirmationRequired", message: expect.stringContaining("confirm") });
    expect(remove).not.toHaveBeenCalled();
    expect(agents).not.toHaveBeenCalled();
  });
});
