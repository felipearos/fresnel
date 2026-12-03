// @vitest-environment node
/**
 * The Create with agent adapter (#167) over a recording `Executor`: no real
 * git and no real `models.ts`, so what is pinned is exactly the invocations
 * the dashboard makes — the whole of its write is one new clone and its install.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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
  const ORIGIN = "https://github.com/example-org/acme-harness.git";
  /** Every step answers 0; the origin read answers the harness's remote. */
  const answer =
    (fails?: (invocation: Invocation) => boolean) =>
    (invocation: Invocation): ExecResult => {
      if (fails?.(invocation)) return { status: 128, stdout: "", stderr: `fatal: ${invocation.args.join(" ")} broke\n` };
      return invocation.args[0] === "remote" && invocation.args[1] === "get-url" ? ok(`${ORIGIN}\n`) : ok();
    };

  it("fetches main, clones the harness shared, checks out a new branch from origin/main, points origin, and installs", async () => {
    const dir = join(scratchDir(), "acme-crm-0123abcd");
    const { calls, exec } = recording(answer());
    const adapter = createConnectorChatAdapter({ exec, bunPath: "/opt/bun", env: ENV });

    await adapter.worktree({ harness: "/srv/ralph", dir, branch: "connector/acme-crm-0123abcd" });

    expect(calls.map(({ command, args, cwd }) => ({ command, args, cwd }))).toEqual([
      { command: "git", args: ["fetch", "--quiet", "origin", "main"], cwd: "/srv/ralph" },
      { command: "git", args: ["remote", "get-url", "origin"], cwd: "/srv/ralph" },
      // The clones' root: missing on a fresh host, and `git clone` makes no missing parent.
      { command: "mkdir", args: ["-p", dirname(dir)], cwd: "/srv/ralph" },
      { command: "git", args: ["clone", "--quiet", "--shared", "--no-checkout", "/srv/ralph", dir], cwd: "/srv/ralph" },
      { command: "git", args: ["fetch", "--quiet", "/srv/ralph", "refs/remotes/origin/main"], cwd: dir },
      { command: "git", args: ["checkout", "--quiet", "--no-track", "-b", "connector/acme-crm-0123abcd", "FETCH_HEAD"], cwd: dir },
      { command: "git", args: ["remote", "set-url", "origin", ORIGIN], cwd: dir },
      { command: "/opt/bun", args: ["install", "--frozen-lockfile"], cwd: dir },
    ]);
    // The install has the time a cold one needs.
    expect(calls.at(-1)?.timeoutMs).toBeGreaterThanOrEqual(300_000);
    // The recorded clone and mkdir are the whole write: the adapter makes no directory of its own.
    expect(existsSync(dir)).toBe(false);
  });

  it("still clones when the fetch of main fails", async () => {
    const dir = join(scratchDir(), "wt");
    const { calls, exec } = recording(answer(({ args, cwd }) => args[0] === "fetch" && cwd === "/srv/ralph"));
    const adapter = createConnectorChatAdapter({ exec, bunPath: "/opt/bun", env: ENV });

    await adapter.worktree({ harness: "/srv/ralph", dir, branch: "connector/acme-1" });

    expect(calls.map(({ args }) => args[0])).toEqual(["fetch", "remote", "-p", "clone", "fetch", "checkout", "remote", "install"]);
    expect(existsSync(dir)).toBe(false);
  });

  it("rejects, naming the step, when the harness's origin cannot be read, and clones nothing", async () => {
    const dir = join(scratchDir(), "wt");
    const { calls, exec } = recording(answer(({ args }) => args[1] === "get-url"));
    const adapter = createConnectorChatAdapter({ exec, bunPath: "/opt/bun", env: ENV });

    await expect(adapter.worktree({ harness: "/srv/ralph", dir, branch: "connector/acme-1" })).rejects.toThrow(
      "reading the harness's origin failed: fatal: remote get-url origin broke",
    );
    expect(calls.map(({ args }) => args[0])).toEqual(["fetch", "remote"]);
  });

  it("rejects when the origin read answers nothing", async () => {
    const { exec } = recording(() => ok());
    const adapter = createConnectorChatAdapter({ exec, bunPath: "/opt/bun", env: ENV });

    await expect(adapter.worktree({ harness: "/srv/ralph", dir: join(scratchDir(), "wt"), branch: "connector/acme-1" })).rejects.toThrow(
      "reading the harness's origin failed",
    );
  });

  it.each([
    ["making the clones' directory", (invocation: Invocation) => invocation.command === "mkdir", ["fetch", "remote", "-p"]],
    ["git clone", (invocation: Invocation) => invocation.args[0] === "clone", ["fetch", "remote", "-p", "clone"]],
    ["fetching main into the clone", (invocation: Invocation) => invocation.args[0] === "fetch" && invocation.args[2] === "/srv/ralph", ["fetch", "remote", "-p", "clone", "fetch"]],
    ["git checkout", (invocation: Invocation) => invocation.args[0] === "checkout", ["fetch", "remote", "-p", "clone", "fetch", "checkout"]],
    ["setting the clone's origin", (invocation: Invocation) => invocation.args[1] === "set-url", ["fetch", "remote", "-p", "clone", "fetch", "checkout", "remote"]],
    ["bun install", (invocation: Invocation) => invocation.args[0] === "install", ["fetch", "remote", "-p", "clone", "fetch", "checkout", "remote", "install"]],
  ] as const)("rejects with the reason when %s fails, and runs nothing after it", async (step, fails, ran) => {
    const dir = join(scratchDir(), "wt");
    const { calls, exec } = recording(answer(fails));
    const adapter = createConnectorChatAdapter({ exec, bunPath: "/opt/bun", env: ENV });

    await expect(adapter.worktree({ harness: "/srv/ralph", dir, branch: "connector/acme-1" })).rejects.toThrow(`${step} failed: fatal:`);
    expect(calls.map(({ args }) => args[0])).toEqual(ran);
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
    // Named as a runner even when it gives no model.
    expect(parseLineup(orchestrator({ runner: "opencode" })).why).toContain("opencode");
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
