/**
 * Opening a ticket in another app on this machine, from the page's side of the
 * process boundary: the harness's `plugins/ticket-openers.ts`, which asks each
 * plugin whether it can. This module names that script's two verbs and narrows
 * what they print; it knows no app by name.
 *
 * It asks through the harness (`cli-read.ts`), which never rejects, so a
 * timeout or a missing `bun` reads as a `problem`, never a 500.
 */
import { isRecord } from "./adapter";
import type { Harness, HarnessSurface } from "./cli-read";
import type { TicketOpenersView, TicketOpenResult } from "./contracts";

const narrowAnswer = (value: unknown): Record<string, unknown> => {
  if (!isRecord(value) || value.version !== 1) throw new Error("printed an unexpected shape");
  return value;
};

const SURFACE = {
  script: "plugins/ticket-openers.ts",
  // Opening may fetch and check out a workspace: past the CLI's own 150s.
  timeoutMs: 160_000,
  // Its JSON says why it refused, whatever status it exits with.
  answersOnFailure: true,
  narrow: narrowAnswer,
};

export const TICKET_OPEN_SURFACE = {
  list: { ...SURFACE, args: ["list"] },
  open: { ...SURFACE, args: ["open", "--plugin"] },
} satisfies Record<string, HarnessSurface<Record<string, unknown>>>;

export interface TicketOpenAdapter {
  list(): Promise<TicketOpenersView>;
  open(id: string, ticket: { ref: string; title: string; url: string }): Promise<TicketOpenResult>;
}

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);

export function createTicketOpenAdapter(config: {
  harness: Harness;
  /** The project's registered checkout: the CLI's folder and its state root. */
  root: string;
}): TicketOpenAdapter {
  const at = config.harness.at({ root: config.root });
  return {
    list: async () => {
      const answer = await at.ask(TICKET_OPEN_SURFACE.list);
      if (!answer.ok) return { openers: [], problem: answer.why };
      const openers = Array.isArray(answer.value.openers) ? answer.value.openers : [];
      return {
        openers: openers.filter(isRecord).flatMap((row) => {
          const id = text(row.id);
          const viewBox = isRecord(row.mark) ? text(row.mark.viewBox) : null;
          const path = isRecord(row.mark) ? text(row.mark.path) : null;
          return id === null ? [] : [{ id, title: text(row.title) ?? id, mark: viewBox === null || path === null ? null : { viewBox, path } }];
        }),
        problem: text(answer.value.problem),
      };
    },
    // The ticket goes on stdin: its title is free text, and argv is no place for it.
    open: async (id, ticket) => {
      const answer = await at.ask(TICKET_OPEN_SURFACE.open, { args: [id], input: JSON.stringify(ticket) });
      return { problem: answer.ok ? text(answer.value.problem) : answer.why };
    },
  };
}
