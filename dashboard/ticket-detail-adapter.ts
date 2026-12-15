/**
 * One ticket in full, for the side panel's ticket tab: open or closed, its
 * description, labels, assignees, comments, the PRs its tracker links and
 * its label edits (where the tracker keeps them),
 * read on demand. The backlog's census holds open tickets only, so a closed
 * one (a done child under its spec) is read here.
 *
 * Read-only by construction: one argv, `tracker/tracker.ts view --json`
 * (`TICKET_DETAIL_SURFACE`, pinned in `read-only.test.ts`), with the ticket
 * number appended, through the project's own tracker (GitHub, Linear, Jira or
 * local), so the dashboard never names a tracker's API itself. The project
 * travels as `RALPH_PROJECT` (its checkout) and `RALPH_PROJECT_ID` (the key a
 * keyed tracker's credential is stored under).
 *
 * Never thrown: a failed read is a problem the tab shows. Each number is read
 * at most every `ttlMs`, and never twice at once (`keyedCache`).
 */
import { join } from "node:path";

import type { Env, TicketCommentView, TicketDetailView, TicketLabelEventView } from "./contracts";
import { createProcessExecutor, guarded, type ExecResult, type Executor } from "./executor";
import { keyedCache } from "./pull-detail-adapter";

/** The ticket tab's command surface — a closed list, asserted by `read-only.test.ts`. */
export const TICKET_DETAIL_SURFACE = {
  view: { script: "tracker/tracker.ts", args: ["view", "--json", "--history"] },
} as const;

export interface TicketDetailAdapter {
  view(number: number): Promise<TicketDetailView | { problem: string }>;
}

type Rec = Record<string, unknown>;
const record = (value: unknown): Rec | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Rec) : null;
const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string" && entry !== "") : []);

/** `tracker.ts view --json` narrowed; null when it is not a ticket. */
export function narrowTicketDetail(value: unknown, readAt: string): TicketDetailView | null {
  const raw = record(value);
  if (raw === null || typeof raw.number !== "number") return null;
  const comments = (Array.isArray(raw.comments) ? raw.comments : []).flatMap((entry): TicketCommentView[] => {
    const comment = record(entry);
    if (comment === null || typeof comment.body !== "string") return [];
    return [{ author: text(comment.author), body: comment.body, at: text(comment.createdAt) }];
  });
  return {
    number: raw.number,
    ref: text(raw.ref) ?? `#${raw.number}`,
    title: text(raw.title) ?? "",
    body: typeof raw.body === "string" ? raw.body : "",
    state: raw.state === "closed" ? "closed" : "open",
    status: text(raw.status),
    closedAs: raw.closedAs === "completed" || raw.closedAs === "canceled" ? raw.closedAs : null,
    closedAt: text(raw.closedAt),
    labels: strings(raw.labels),
    assignees: strings(raw.assignees),
    author: text(raw.author),
    url: text(raw.url),
    pullRequests: strings(raw.pullRequests),
    comments,
    labelEvents: Array.isArray(raw.labelEvents)
      ? raw.labelEvents.flatMap((entry): TicketLabelEventView[] => {
          const event = record(entry);
          const label = text(event?.label);
          const at = text(event?.at);
          if (event === null || label === null || at === null || (event.action !== "added" && event.action !== "removed")) return [];
          return [{ label, action: event.action, actor: text(event.actor), at }];
        })
      : null,
    readAt,
  };
}

/** The CLI's own reason: the last line it printed to stderr, after any progress lines. */
const lastLine = (result: ExecResult): string =>
  (result.stderr.trim().split("\n").at(-1) ?? "").trim() || `tracker.ts view exited ${String(result.status)}`;

export function createTicketDetailAdapter(options: {
  /** The harness checkout holding `tracker/tracker.ts`. */
  cliDir: string;
  bunPath: string;
  project: { id: string; root: string };
  env?: Env;
  exec?: Executor;
  timeoutMs?: number;
  ttlMs?: number;
  now?: () => number;
}): TicketDetailAdapter {
  const exec = guarded(options.exec ?? createProcessExecutor({ timeoutMs: options.timeoutMs ?? 30_000 }));
  const env: Env = { ...(options.env ?? (process.env as Env)), RALPH_PROJECT: options.project.root, RALPH_PROJECT_ID: options.project.id };
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? 3_000;

  const read = async (number: number): Promise<TicketDetailView | { problem: string }> => {
    const { view } = TICKET_DETAIL_SURFACE;
    const result = await exec({
      command: options.bunPath,
      args: [join(options.cliDir, view.script), ...view.args, String(number)],
      cwd: options.cliDir,
      env,
    });
    if (result.status !== 0) return { problem: lastLine(result) };
    let parsed: unknown;
    try {
      parsed = JSON.parse(result.stdout);
    } catch {
      return { problem: "tracker.ts view answered something other than JSON" };
    }
    return narrowTicketDetail(parsed, new Date(now()).toISOString()) ?? { problem: "tracker.ts view answered something other than a ticket" };
  };

  return { view: keyedCache(read, { ttlMs, now, keep: (answer) => !("problem" in answer) }) };
}
