/**
 * The Update button's way to the harness: `loop/harness-reload.ts`, which
 * updates one checkout and asks every agent on older code to go on with the new
 * one. It stops nobody, and asks nobody twice.
 *
 * It says only whether the agents were asked. How far they have got is the
 * version reading's to say (`harness-version-adapter.ts`), so that a page
 * opened later, or on another device, reads the same. A CLI that did not
 * answer is reported in this module's words, never by quoting its output.
 */
import { join, resolve } from "node:path";

import { defaultBunPath, isRecord } from "./adapter";
import type { Env } from "./contracts";
import { guarded, type Executor } from "./executor";

/** The one command line; a run adds the checkout's path. The read-only suite pins it. */
export const HARNESS_UPDATE_SURFACE = {
  update: { script: "loop/harness-reload.ts", args: ["--home"] },
} as const;

/** Over the CLI's own worst case, about five and a half minutes, so that it ends in its answer and not in a kill. */
export const HARNESS_UPDATE_TIMEOUT_MS = 360_000;

export interface HarnessUpdateAnswer {
  /** Why nobody was asked, as a sentence; null when the checkout has the newest code. */
  problem: string | null;
  /** The agents that could not be asked. */
  failed: { worktree: string; loop: string | null; why: string }[];
}

export interface HarnessUpdateAdapter {
  /** Update one checkout and ask its agents. Never rejects. */
  update(checkout: string): Promise<HarnessUpdateAnswer>;
}

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

/** Null when it is not what the CLI promises. */
function answerOf(printed: unknown): HarnessUpdateAnswer | null {
  if (!isRecord(printed) || printed.version !== 1 || printed.dryRun !== false || !Array.isArray(printed.agents)) return null;
  if (printed.reason !== null && text(printed.reason) === null) return null;
  const failed = printed.agents.flatMap((agent: unknown) => {
    if (!isRecord(agent) || (agent.result !== "failed" && agent.result !== "unknown")) return [];
    const worktree = text(agent.worktree);
    return worktree === null ? [] : [{ worktree, loop: text(agent.loop), why: text(agent.why) ?? "it did not say why" }];
  });
  return { problem: text(printed.reason), failed };
}

export function createHarnessUpdateAdapter(config: { cliDir: string; bunPath?: string; env?: Env; exec: Executor }): HarnessUpdateAdapter {
  const cliDir = resolve(config.cliDir);
  const exec = guarded(config.exec);
  return {
    update: async (checkout) => {
      const { script, args } = HARNESS_UPDATE_SURFACE.update;
      const result = await exec({
        command: config.bunPath ?? defaultBunPath(),
        args: [join(cliDir, script), ...args, checkout],
        cwd: cliDir,
        env: { ...process.env, ...config.env },
      });
      const failed = (why: string): HarnessUpdateAnswer => ({ problem: `The update ${why}.`, failed: [] });
      if (result.status === null) return failed("did not finish");
      if (result.status !== 0) return failed(`ended with an error (exit ${String(result.status)})`);
      try {
        return answerOf(JSON.parse(result.stdout)) ?? failed("gave an answer this page cannot read");
      } catch {
        return failed("gave an answer this page cannot read");
      }
    },
  };
}
