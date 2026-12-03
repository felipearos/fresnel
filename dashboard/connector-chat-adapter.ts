/**
 * What a Create with agent chat needs from outside the dashboard (#167): a
 * clone of the harness for the agent to write the Custom connector in, and
 * the lineup's default agent to run it on.
 *
 * Both go through the `Executor`, as every other CLI the dashboard runs:
 *
 *   - the clone is `git clone --shared --no-checkout <harness> <dir>`, after a
 *     `git fetch` of main in the harness and a `mkdir -p` of the clones' root
 *     (missing on a fresh host, and `git clone` makes no missing parent), then a fetch of the harness's
 *     `origin/main` into the clone and a checkout of a new `--no-track` branch
 *     from it, the clone's `origin` pointed at the harness's own remote, and
 *     `bun install --frozen-lockfile` (the turn has no network to install
 *     with). A CLONE, not a worktree: its `.git` is a directory inside it, so
 *     nothing the agent can write (config, hooks) is part of the harness's
 *     `.git`; `--shared` borrows the harness's objects read-only through
 *     alternates. A NEW checkout, never the one the loops and this dashboard
 *     run from, so nothing the agent writes is live before its PR merges. That
 *     and the root are the whole write: `CONNECTOR_CHAT_SURFACE` is pinned argv by argv in
 *     `read-only.test.ts`, which also holds this module to no file write of
 *     its own.
 *   - No name-guard pre-push hook is installed in the clone
 *     (`tools/name-guard.ts --install`): the push runs OUTSIDE the turn's
 *     sandbox, through `dashboard/connector-push.sh`, which runs no hook and
 *     reads nothing of the clone's git dir as its own; a hook there would be
 *     agent-writable code. The PR's review and CI are where a client name is
 *     caught.
 *   - the lineup is `models/models.ts --json`, a read, resolved for a loop
 *     name no project rosters (`LINEUP_LOOP`), so it is the project's default
 *     block (or the file's), never a running loop's own.
 *
 * Neither throws past its own contract: the worktree rejects with a reason the
 * route shows, and the lineup always answers, with `why` when it has no model.
 */
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import type { Env } from "./contracts";
import type { Executor } from "./executor";

export const CONNECTOR_CHAT_SURFACE = {
  git: {
    command: "git",
    fetch: ["fetch", "--quiet", "origin", "main"],
    clone: ["clone", "--quiet", "--shared", "--no-checkout"],
    fetchBase: ["fetch", "--quiet"],
    base: "refs/remotes/origin/main",
    // `--no-track`: a branch made from main would otherwise track it, and a
    // bare `git push` under `push.default=upstream` lands there.
    checkout: ["checkout", "--quiet", "--no-track", "-b"],
    head: "FETCH_HEAD",
    originUrl: ["remote", "get-url", "origin"],
    setOrigin: ["remote", "set-url", "origin"],
  },
  // The clones' root, made on the first chat: `git clone` makes the clone's
  // own directory but not a missing parent, and on a fresh host the root
  // does not exist yet.
  mkdir: { command: "mkdir", args: ["-p"] },
  install: ["install", "--frozen-lockfile"],
  models: { script: "models/models.ts", json: "--json" },
} as const;

/** A loop name no roster holds, so `models.ts` falls back to the default block. */
export const LINEUP_LOOP = "connector-chat";

/** Where Create chats' clones go unless told otherwise. */
export const defaultConnectorRoot = (): string => join(homedir(), ".local", "share", "ralph", "connector-worktrees");

const FETCH_TIMEOUT_MS = 60_000;
const CLONE_TIMEOUT_MS = 120_000;
const GIT_TIMEOUT_MS = 30_000;
const INSTALL_TIMEOUT_MS = 300_000;
const LINEUP_TIMEOUT_MS = 20_000;

export interface ConnectorChatAdapterConfig {
  exec: Executor;
  bunPath: string;
  env?: Env;
}

/**
 * The environment `models.ts` resolves in: the dashboard's, without any
 * per-stage override a loop's start line would carry, for `LINEUP_LOOP`.
 */
export function lineupEnv(env: Env, project: string | null): Env {
  const out: Env = {};
  for (const [key, value] of Object.entries(env)) {
    if (/^RALPH_(MODEL|RUNNER)_/.test(key) || key === "RALPH_LOOP_NAME" || key === "RALPH_PROJECT_ID") continue;
    out[key] = value;
  }
  out.RALPH_LOOP_NAME = LINEUP_LOOP;
  if (project !== null) out.RALPH_PROJECT_ID = project;
  return out;
}

/** The orchestrator stage out of `models.ts --json`, or why there is none to use. */
export function parseLineup(stdout: string): { model: string | null; effort: string | null; why: string | null } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return { model: null, effort: null, why: "the lineup's answer was not JSON" };
  }
  const stage = (parsed as { stages?: { orchestrator?: { model?: unknown; runner?: unknown; effort?: unknown } } } | null)?.stages?.orchestrator;
  // The runner first, so a non-claude lineup is named as one even when it
  // gives no model.
  if (stage !== undefined && stage !== null && typeof stage.runner === "string" && stage.runner !== "claude") {
    return { model: null, effort: null, why: `the lineup's default orchestrator runs on ${stage.runner}, and the chat runs claude` };
  }
  if (stage === undefined || stage === null || typeof stage.model !== "string" || stage.model === "") {
    return { model: null, effort: null, why: "the lineup names no orchestrator model" };
  }
  if (stage.runner !== "claude") {
    return { model: null, effort: null, why: `the lineup's default orchestrator runs on ${String(stage.runner)}, and the chat runs claude` };
  }
  return { model: stage.model, effort: typeof stage.effort === "string" && stage.effort !== "" ? stage.effort : null, why: null };
}

export function createConnectorChatAdapter(config: ConnectorChatAdapterConfig) {
  const env = config.env ?? (process.env as Env);
  const git = CONNECTOR_CHAT_SURFACE.git;
  return {
    async worktree(input: { harness: string; dir: string; branch: string }): Promise<void> {
      const fail = (step: string, result: { status: number | null; stdout: string; stderr: string }): Error =>
        new Error(`${step} failed: ${(result.stderr.trim() || result.stdout.trim() || `exit ${String(result.status)}`).slice(0, 500)}`);
      // A failed fetch is not fatal: the last-fetched origin/main is still a
      // base, a little older, and the PR is rebased by the queue anyway.
      await config.exec({ command: git.command, args: [...git.fetch], cwd: input.harness, env, timeoutMs: FETCH_TIMEOUT_MS });
      const url = await config.exec({ command: git.command, args: [...git.originUrl], cwd: input.harness, env, timeoutMs: GIT_TIMEOUT_MS });
      const origin = url.stdout.trim();
      if (url.status !== 0 || origin === "") throw fail("reading the harness's origin", url);
      const steps: { step: string; command: string; args: string[]; cwd: string; timeoutMs: number }[] = [
        {
          step: "making the clones' directory",
          command: CONNECTOR_CHAT_SURFACE.mkdir.command,
          args: [...CONNECTOR_CHAT_SURFACE.mkdir.args, dirname(input.dir)],
          cwd: input.harness,
          timeoutMs: GIT_TIMEOUT_MS,
        },
        { step: "git clone", command: git.command, args: [...git.clone, input.harness, input.dir], cwd: input.harness, timeoutMs: CLONE_TIMEOUT_MS },
        { step: "fetching main into the clone", command: git.command, args: [...git.fetchBase, input.harness, git.base], cwd: input.dir, timeoutMs: CLONE_TIMEOUT_MS },
        { step: "git checkout", command: git.command, args: [...git.checkout, input.branch, git.head], cwd: input.dir, timeoutMs: CLONE_TIMEOUT_MS },
        { step: "setting the clone's origin", command: git.command, args: [...git.setOrigin, origin], cwd: input.dir, timeoutMs: GIT_TIMEOUT_MS },
        { step: "bun install", command: config.bunPath, args: [...CONNECTOR_CHAT_SURFACE.install], cwd: input.dir, timeoutMs: INSTALL_TIMEOUT_MS },
      ];
      for (const { step, command, args, cwd, timeoutMs } of steps) {
        const result = await config.exec({ command, args, cwd, env, timeoutMs });
        if (result.status !== 0) throw fail(step, result);
      }
    },
    async lineup(cliDir: string, project: string | null): Promise<{ model: string | null; effort: string | null; why: string | null }> {
      try {
        const read = await config.exec({
          command: config.bunPath,
          args: [CONNECTOR_CHAT_SURFACE.models.script, CONNECTOR_CHAT_SURFACE.models.json],
          cwd: cliDir,
          env: lineupEnv(env, project),
          timeoutMs: LINEUP_TIMEOUT_MS,
        });
        if (read.status !== 0) return { model: null, effort: null, why: `the lineup could not be read: ${read.stderr.trim().slice(0, 200) || `exit ${String(read.status)}`}` };
        return parseLineup(read.stdout);
      } catch (error) {
        return { model: null, effort: null, why: `the lineup could not be read: ${error instanceof Error ? error.message : String(error)}` };
      }
    },
  };
}

export type ConnectorChatAdapter = ReturnType<typeof createConnectorChatAdapter>;
