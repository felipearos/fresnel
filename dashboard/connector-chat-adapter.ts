/**
 * What a Create with agent chat needs from outside the dashboard (#167): a
 * worktree of the harness for the agent to write the Custom connector in, and
 * the lineup's default agent to run it on.
 *
 * Both go through the `Executor`, as every other CLI the dashboard runs:
 *
 *   - the worktree is `git worktree add --no-track -b <branch> <dir> origin/main` on the
 *     harness checkout, after a `git fetch` of main. A NEW checkout, never the
 *     one the loops and this dashboard run from, so nothing the agent writes
 *     is live before its PR merges; the branch is new, so no loop's branch is
 *     touched. That is the whole write: `CONNECTOR_CHAT_SURFACE` is pinned
 *     argv by argv in `read-only.test.ts`, which also holds this module to no
 *     file write of its own.
 *   - the lineup is `models/models.ts --json`, a read, resolved for a loop
 *     name no project rosters (`LINEUP_LOOP`), so it is the project's default
 *     block (or the file's), never a running loop's own.
 *
 * Neither throws past its own contract: the worktree rejects with a reason the
 * route shows, and the lineup always answers, with `why` when it has no model.
 */
import { homedir } from "node:os";
import { join } from "node:path";

import type { Env } from "./contracts";
import type { Executor } from "./executor";

export const CONNECTOR_CHAT_SURFACE = {
  git: {
    command: "git",
    fetch: ["fetch", "--quiet", "origin", "main"],
    // `--no-track`: a branch made from origin/main would otherwise track
    // main, and a bare `git push` under `push.default=upstream` lands there.
    worktreeAdd: ["worktree", "add", "--no-track", "-b"],
    base: "origin/main",
  },
  models: { script: "models/models.ts", json: "--json" },
} as const;

/** A loop name no roster holds, so `models.ts` falls back to the default block. */
export const LINEUP_LOOP = "connector-chat";

/** Where Create chats' worktrees go unless told otherwise. */
export const defaultConnectorRoot = (): string => join(homedir(), ".local", "share", "ralph", "connector-worktrees");

const FETCH_TIMEOUT_MS = 60_000;
const ADD_TIMEOUT_MS = 120_000;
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
  if (stage === undefined || typeof stage.model !== "string" || stage.model === "") {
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
      // A failed fetch is not fatal: the last-fetched origin/main is still a
      // base, a little older, and the PR is rebased by the queue anyway.
      await config.exec({ command: git.command, args: [...git.fetch], cwd: input.harness, env, timeoutMs: FETCH_TIMEOUT_MS });
      const added = await config.exec({
        command: git.command,
        args: [...git.worktreeAdd, input.branch, input.dir, git.base],
        cwd: input.harness,
        env,
        timeoutMs: ADD_TIMEOUT_MS,
      });
      if (added.status !== 0) throw new Error((added.stderr.trim() || added.stdout.trim() || "git worktree add failed").slice(0, 500));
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
