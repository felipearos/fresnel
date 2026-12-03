// @vitest-environment node
/**
 * The Create with agent adapter (#167) over a recording `Executor`: no real
 * git and no real `models.ts`, so what is pinned is exactly the invocations
 * the dashboard makes — the whole of its write is one new worktree.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createConnectorChatAdapter, LINEUP_LOOP, lineupEnv, parseLineup } from "./connector-chat-adapter";
import type { Env } from "./contracts";
import type { ExecResult, Invocation } from "./executor";

const scratch: string[] = [];

afterEach(() => {
  scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

function scratchDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ralph-connector-chat-"));
  scratch.push(dir);
  return dir;
}

const ok = (stdout = ""): ExecResult => ({ status: 0, stdout, stderr: "" });

/** An executor that records every invocation and answers from `answer`. */
function recording(answer: (invocation: Invocation) => ExecResult | Promise<ExecResult>): { calls: Invocation[]; exec: (invocation: Invocation) => Promise<ExecResult> } {
  const calls: Invocation[] = [];
  return {
    calls,
    exec: async (invocation) => {
      calls.push(invocation);
      return answer(invocation);
    },
  };
}

const ENV: Env = {
  PATH: "/usr/bin",
  HOME: "/home/acme",
  RALPH_MODEL_ORCHESTRATOR: "claude-other",
  RALPH_RUNNER_ORCHESTRATOR: "codex",
  RALPH_LOOP_NAME: "rafa",
  RALPH_PROJECT_ID: "acme-app",
  RALPH_HOME: "/srv/ralph",
};

const orchestrator = (stage: Record<string, unknown>): string => JSON.stringify({ stages: { orchestrator: stage } });

describe("worktree", () => {
  it("fetches main, then adds a worktree on a new branch from origin/main, both in the harness", async () => {
    const dir = join(scratchDir(), "acme-crm-0123abcd");
    const { calls, exec } = recording(() => ok());
    const adapter = createConnectorChatAdapter({ exec, bunPath: "/opt/bun", env: ENV });

    await adapter.worktree({ harness: "/srv/ralph", dir, branch: "connector/acme-crm-0123abcd" });

    expect(calls.map(({ command, args, cwd }) => ({ command, args, cwd }))).toEqual([
      { command: "git", args: ["fetch", "--quiet", "origin", "main"], cwd: "/srv/ralph" },
      { command: "git", args: ["worktree", "add", "-b", "connector/acme-crm-0123abcd", dir, "origin/main"], cwd: "/srv/ralph" },
    ]);
    // The transcript's directory: a fresh checkout has no `.ralph/logs`.
    expect(existsSync(join(dir, ".ralph", "logs"))).toBe(true);
  });

  it("still adds the worktree when the fetch fails", async () => {
    const dir = join(scratchDir(), "wt");
    const { calls, exec } = recording(({ args }) => (args[0] === "fetch" ? { status: 128, stdout: "", stderr: "could not resolve host" } : ok()));
    const adapter = createConnectorChatAdapter({ exec, bunPath: "/opt/bun", env: ENV });

    await adapter.worktree({ harness: "/srv/ralph", dir, branch: "connector/acme-1" });

    expect(calls.map(({ args }) => args[0])).toEqual(["fetch", "worktree"]);
    expect(existsSync(join(dir, ".ralph", "logs"))).toBe(true);
  });

  it("rejects with git's stderr when the add fails, and makes no directory", async () => {
    const dir = join(scratchDir(), "wt");
    const { exec } = recording(({ args }) =>
      args[0] === "worktree" ? { status: 128, stdout: "", stderr: "fatal: a branch named 'connector/acme-1' already exists\n" } : ok(),
    );
    const adapter = createConnectorChatAdapter({ exec, bunPath: "/opt/bun", env: ENV });

    await expect(adapter.worktree({ harness: "/srv/ralph", dir, branch: "connector/acme-1" })).rejects.toThrow(
      "fatal: a branch named 'connector/acme-1' already exists",
    );
    expect(existsSync(dir)).toBe(false);
  });
});

describe("lineupEnv", () => {
  it("drops per-stage overrides and the loop's own identity, and names the lineup loop", () => {
    expect(lineupEnv(ENV, "acme-app")).toEqual({
      PATH: "/usr/bin",
      HOME: "/home/acme",
      RALPH_HOME: "/srv/ralph",
      RALPH_LOOP_NAME: LINEUP_LOOP,
      RALPH_PROJECT_ID: "acme-app",
    });
  });

  it("leaves the project out when there is none", () => {
    const env = lineupEnv(ENV, null);
    expect(env.RALPH_LOOP_NAME).toBe(LINEUP_LOOP);
    expect("RALPH_PROJECT_ID" in env).toBe(false);
  });
});

describe("parseLineup", () => {
  it("takes a claude orchestrator's model and effort", () => {
    expect(parseLineup(orchestrator({ model: "claude-test-model", runner: "claude", effort: "high" }))).toEqual({
      model: "claude-test-model",
      effort: "high",
      why: null,
    });
    expect(parseLineup(orchestrator({ model: "claude-test-model", runner: "claude" }))).toEqual({ model: "claude-test-model", effort: null, why: null });
  });

  it("passes no model when the orchestrator runs on another runner, and says why", () => {
    const read = parseLineup(orchestrator({ model: "gpt-x", runner: "codex", effort: "high" }));
    expect(read.model).toBeNull();
    expect(read.effort).toBeNull();
    expect(read.why).toContain("codex");
  });

  it("says why on an answer that is not JSON or names no orchestrator", () => {
    expect(parseLineup("not json").why).toContain("not JSON");
    expect(parseLineup("{}").model).toBeNull();
    expect(parseLineup("{}").why).not.toBeNull();
    expect(parseLineup("null").why).not.toBeNull();
  });
});

describe("lineup", () => {
  it("runs models.ts --json in the CLI dir, in the lineup's environment", async () => {
    const { calls, exec } = recording(() => ok(orchestrator({ model: "claude-test-model", runner: "claude", effort: "high" })));
    const adapter = createConnectorChatAdapter({ exec, bunPath: "/opt/bun", env: ENV });

    expect(await adapter.lineup("/srv/ralph", "acme-app")).toEqual({ model: "claude-test-model", effort: "high", why: null });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.command).toBe("/opt/bun");
    expect(calls[0]!.args).toEqual(["models/models.ts", "--json"]);
    expect(calls[0]!.cwd).toBe("/srv/ralph");
    expect(calls[0]!.env).toEqual(lineupEnv(ENV, "acme-app"));
  });

  it("answers with why on a non-zero exit", async () => {
    const { exec } = recording(() => ({ status: 1, stdout: "", stderr: "models.json: unexpected token" }));
    const read = await createConnectorChatAdapter({ exec, bunPath: "/opt/bun", env: ENV }).lineup("/srv/ralph", null);
    expect(read.model).toBeNull();
    expect(read.why).toContain("unexpected token");
  });

  it("answers with why, never a rejection, when the executor throws", async () => {
    const exec = async (): Promise<ExecResult> => {
      throw new Error("spawn /opt/bun ENOENT");
    };
    const read = await createConnectorChatAdapter({ exec, bunPath: "/opt/bun", env: ENV }).lineup("/srv/ralph", null);
    expect(read.model).toBeNull();
    expect(read.why).toContain("ENOENT");
  });
});
