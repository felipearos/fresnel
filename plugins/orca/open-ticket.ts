/**
 * `open-ticket`: a ticket as an Orca workspace of the project, linked to it.
 *
 * The workspace that already carries the ticket's address is brought up again,
 * so a second click makes no second checkout. Otherwise the project's checkout
 * is added to Orca if it is not there, and a workspace is made. No agent is
 * started in it: opening a ticket is not asking for work on it.
 *
 * Run by `plugins/ticket-openers.ts` for an operator, never by a loop.
 */
import { accessSync, constants, realpathSync } from "node:fs";
import { delimiter, join } from "node:path";

import type { TicketRef } from "../ticket-openers";
import { invokeOrca, type Called } from "./cli";

export const OPEN_TICKET_VERBS = ["open", "reference find", "repo list", "repo add", "worktree activate", "worktree create"] as const;
export type OpenTicketVerb = (typeof OPEN_TICKET_VERBS)[number];
export type OpenTicketCall = (verb: OpenTicketVerb, args: string[]) => Called;

/** Creating may fetch and check out the repository. */
const SLOW_MS = 120_000;

export const callOrcaToOpen: OpenTicketCall = (verb, args) =>
  invokeOrca(verb, args, OPEN_TICKET_VERBS, "orca-open-ticket", ["--inject", "--agent", "--prompt"], verb === "worktree create" ? SLOW_MS : 30_000);

/**
 * The CLI to run, or null when there is none. On Linux a bare `orca` outside
 * Orca's own terminals is GNOME's screen reader, which would start speaking.
 */
export function findCli(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  const named = env.RALPH_ORCA_CLI?.trim();
  const command = named || (platform === "linux" ? "orca-ide" : "orca");
  const candidates = command.includes("/") ? [command] : (env.PATH ?? "").split(delimiter).filter(Boolean).map((dir) => join(dir, command));
  return (
    candidates.find((path) => {
      try {
        accessSync(path, constants.X_OK);
        return true;
      } catch {
        return false;
      }
    }) ?? null
  );
}

/** `72-publish-the-copr-project`: a folder and a branch, so plain characters only. */
export function workspaceName({ ref, title }: Pick<TicketRef, "ref" | "title">): string {
  const slug = `${ref} ${title}`
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 50)
    .replace(/^-+|-+$/g, "");
  return slug || "ticket";
}

const rows = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((row): row is Record<string, unknown> => typeof row === "object" && row !== null) : [];

const real = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

export function openTicketInOrca(root: string, ticket: TicketRef, call: OpenTicketCall = callOrcaToOpen): { ok: boolean; why?: string } {
  const failed = (ran: Called) => ({ ok: false, why: ran.why });
  const opened = call("open", []);
  if (!opened.ok) return failed(opened);

  const found = call("reference find", [ticket.url]);
  // Not knowing is not "none": a second checkout is worse than an error to read.
  if (!found.ok) return failed(found);
  const held = rows(found.result?.matches)
    .map((match) => match.workspace as Record<string, unknown> | undefined)
    // A folder workspace cannot be brought up from the CLI.
    .find((workspace) => workspace?.kind === "worktree" && typeof workspace.id === "string");
  if (held !== undefined) {
    const shown = call("worktree activate", ["--worktree", `id:${String(held.id)}`]);
    return shown.ok ? { ok: true } : failed(shown);
  }

  const repos = call("repo list", []);
  if (!repos.ok) return failed(repos);
  const known = rows(repos.result?.repos).find((repo) => typeof repo.path === "string" && real(repo.path) === real(root));
  if (known === undefined) {
    const added = call("repo add", ["--path", root]);
    if (!added.ok) return failed(added);
  }
  const repo = typeof known?.id === "string" ? `id:${known.id}` : `path:${root}`;
  const made = call("worktree create", ["--repo", repo, "--name", workspaceName(ticket), "--reference", ticket.url, "--no-parent", "--activate"]);
  return made.ok ? { ok: true } : failed(made);
}
