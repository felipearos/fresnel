/**
 * Opening a ticket in another app on this machine, from the page's side of the
 * process boundary: the harness's `plugins/ticket-openers.ts`, which asks each
 * plugin whether it can. This module names that script's two verbs and narrows
 * what they print; it knows no app by name.
 *
 * It owns the executor behind `guarded()`, so a timeout or a missing `bun`
 * reads as a `problem`, never a 500.
 */
import { join, resolve } from "node:path";

import { defaultBunPath, isRecord } from "./adapter";
import type { Env, TicketOpenersView, TicketOpenResult } from "./contracts";
import { guarded, type ExecResult, type Executor } from "./executor";

export const TICKET_OPEN_SURFACE = {
  list: { script: "plugins/ticket-openers.ts", args: ["list"] },
  open: { script: "plugins/ticket-openers.ts", args: ["open", "--plugin"] },
} as const;

export interface TicketOpenAdapter {
  list(): Promise<TicketOpenersView>;
  open(id: string, ticket: { ref: string; title: string; url: string }): Promise<TicketOpenResult>;
}

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);

function answerOf(result: ExecResult): Record<string, unknown> | { problem: string } {
  try {
    const value: unknown = JSON.parse(result.stdout);
    if (isRecord(value) && value.version === 1) return value;
  } catch {
    // Said below.
  }
  return { problem: result.stderr.trim().split("\n").at(-1) || `ticket-openers.ts ${result.status === null ? "did not finish" : `exited ${result.status} without an answer`}` };
}

export function createTicketOpenAdapter(config: { cliDir: string; root: string; bunPath?: string; env?: Env; exec: Executor }): TicketOpenAdapter {
  const cliDir = resolve(config.cliDir);
  const root = resolve(config.root);
  const env: Env = { ...process.env, ...config.env, RALPH_STATE_ROOT: root };
  const exec = guarded(config.exec);
  const run = async (surface: { script: string; args: readonly string[] }, extra: string[] = [], input?: string) =>
    answerOf(
      await exec({
        command: config.bunPath ?? defaultBunPath(),
        args: [join(cliDir, surface.script), ...surface.args, ...extra],
        cwd: root,
        env,
        ...(input === undefined ? {} : { input }),
      }),
    );
  return {
    list: async () => {
      const answer = await run(TICKET_OPEN_SURFACE.list);
      const openers = "openers" in answer && Array.isArray(answer.openers) ? answer.openers : [];
      return {
        openers: openers.filter(isRecord).flatMap((row) => {
          const id = text(row.id);
          const viewBox = isRecord(row.mark) ? text(row.mark.viewBox) : null;
          const path = isRecord(row.mark) ? text(row.mark.path) : null;
          return id === null ? [] : [{ id, title: text(row.title) ?? id, mark: viewBox === null || path === null ? null : { viewBox, path } }];
        }),
        problem: text(answer.problem),
      };
    },
    // The ticket goes on stdin: its title is free text, and argv is no place for it.
    open: async (id, ticket) => ({ problem: text((await run(TICKET_OPEN_SURFACE.open, [id], JSON.stringify(ticket))).problem) }),
  };
}
