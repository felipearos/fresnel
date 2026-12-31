/**
 * Opening a ticket in another app on this machine, and what is open there now,
 * from the page's side of the process boundary: the harness's
 * `plugins/ticket-openers.ts` and `plugins/ticket-work.ts`, which ask each
 * plugin. This module names those scripts' verbs and narrows what they print;
 * it knows no app by name.
 *
 * It asks through the harness (`cli-read.ts`), which never rejects, so a
 * timeout or a missing `bun` reads as a `problem`, never a 500.
 */
import { isRecord } from "./adapter";
import type { Harness, HarnessSurface } from "./cli-read";
import type { TicketOpenersView, TicketOpenerView, TicketOpenResult, TicketWorkView } from "./contracts";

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
  // Each plugin has 5s, and the Backlog asks again soon.
  work: { ...SURFACE, script: "plugins/ticket-work.ts", timeoutMs: 30_000, args: ["list"] },
} satisfies Record<string, HarnessSurface<Record<string, unknown>>>;

export interface TicketOpenAdapter {
  list(): Promise<TicketOpenersView>;
  work(): Promise<TicketWorkView>;
  open(id: string, ticket: { ref: string; title: string; url: string }): Promise<TicketOpenResult>;
}

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);

/** An app as a script prints it, or null without an id. */
function appOf(row: unknown): TicketOpenerView | null {
  if (!isRecord(row)) return null;
  const id = text(row.id);
  const viewBox = isRecord(row.mark) ? text(row.mark.viewBox) : null;
  const path = isRecord(row.mark) ? text(row.mark.path) : null;
  return id === null ? null : { id, title: text(row.title) ?? id, mark: viewBox === null || path === null ? null : { viewBox, path } };
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((one): one is string => typeof one === "string") : []);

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
        openers: openers.map(appOf).filter((app) => app !== null),
        problem: text(answer.value.problem),
      };
    },
    work: async () => {
      const answer = await at.ask(TICKET_OPEN_SURFACE.work);
      if (!answer.ok) return { work: [], problem: answer.why };
      const rows = Array.isArray(answer.value.work) ? answer.value.work : [];
      return {
        work: rows.filter(isRecord).flatMap((row) => {
          const app = appOf(row.app);
          if (app === null) return [];
          return [{ app, name: text(row.name) ?? app.title, state: row.state === "working" ? ("working" as const) : ("waiting" as const), at: text(row.at), issues: strings(row.issues), pulls: strings(row.pulls) }];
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
