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
 * It asks through the harness (`cli-read.ts`), which never rejects: a failed
 * read is a problem the tab shows. Each number is read
 * at most every `ttlMs`, and never twice at once (`keyedCache`).
 */
import type { Harness, HarnessSurface } from "./cli-read";
import type { TicketCommentView, TicketDetailView, TicketLabelEventView } from "./contracts";
import { keyedCache } from "./pull-detail-adapter";

export interface TicketDetailAdapter {
  view(number: number): Promise<TicketDetailView | { problem: string }>;
}

type Rec = Record<string, unknown>;
const record = (value: unknown): Rec | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Rec) : null;
const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string" && entry !== "") : []);

/** `tracker.ts view --json` narrowed, all but when it was read; throws on what is not a ticket. */
export function narrowTicketDetail(value: unknown): Omit<TicketDetailView, "readAt"> {
  const raw = record(value);
  if (raw === null || typeof raw.number !== "number") throw new Error("answered something other than a ticket");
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
  };
}

/** The ticket tab's command surface: a closed list, asserted by `read-only.test.ts`. */
export const TICKET_DETAIL_SURFACE = {
  view: {
    script: "tracker/tracker.ts",
    args: ["view", "--json", "--history"],
    // The tracker is asked over the network, on demand.
    timeoutMs: 30_000,
    narrow: narrowTicketDetail,
  },
} satisfies Record<string, HarnessSurface<Omit<TicketDetailView, "readAt">>>;

export function createTicketDetailAdapter(options: {
  harness: Harness;
  project: { id: string; root: string };
  ttlMs?: number;
  now?: () => number;
}): TicketDetailAdapter {
  // No `root`, on purpose: the command runs in the harness checkout and gets no
  // `RALPH_STATE_ROOT`. The tracker needs only the project's config and id.
  const at = options.harness.at({ config: options.project.root, id: options.project.id });
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? 3_000;

  const read = async (number: number): Promise<TicketDetailView | { problem: string }> => {
    const answer = await at.ask(TICKET_DETAIL_SURFACE.view, { args: [String(number)] });
    return answer.ok ? { ...answer.value, readAt: new Date(now()).toISOString() } : { problem: answer.why };
  };

  return { view: keyedCache(read, { ttlMs, now, keep: (answer) => !("problem" in answer) }) };
}
