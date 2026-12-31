/**
 * The ticket tab's **Open in** menu and the Backlog's app marks, local only, answered by the registry:
 *
 *   GET  /api/ticket/openers   the apps on this machine that can show a ticket
 *   GET  /api/ticket/work      what is open in those apps now, and its tickets
 *   POST /api/ticket/open      {"number", "opener"}  show one there
 *
 * The page names a ticket by its number: its address and title are read here,
 * through the project's tracker, so no address the page made up reaches the
 * app's command line. An app that refused is a `problem`, answered 200.
 */
import { ControlRouteError, invalid, readBody } from "./command-requests";
import type { LocalContext } from "./local-world";
import { NOT_SERVED, type RouteWorld } from "./route-table";
import type { TicketDetailAdapter } from "./ticket-detail-adapter";
import type { TicketOpenAdapter } from "./ticket-open-adapter";

type TicketOpenRows = Pick<RouteWorld<LocalContext>, "GET /api/ticket/openers" | "GET /api/ticket/work" | "POST /api/ticket/open">;

/** A plugin's folder name; anything else never reaches the CLI. */
const OPENER = /^[a-z][a-z0-9-]{0,40}$/;

export function parseTicketOpenRequest(body: unknown): { number: number; opener: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw invalid("the request body must be a JSON object");
  const { number, opener } = body as Record<string, unknown>;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number <= 0) throw invalid("'number' must be a ticket number");
  if (typeof opener !== "string" || !OPENER.test(opener)) throw invalid("'opener' must name an app from /api/ticket/openers");
  return { number, opener };
}

export function ticketOpenGroup(openers: TicketOpenAdapter | undefined, tickets: TicketDetailAdapter | undefined): TicketOpenRows {
  if (openers === undefined || tickets === undefined) return { "GET /api/ticket/openers": NOT_SERVED, "GET /api/ticket/work": NOT_SERVED, "POST /api/ticket/open": NOT_SERVED };
  return {
    "GET /api/ticket/openers": async () => ({ body: await openers.list() }),
    "GET /api/ticket/work": async () => ({ body: await openers.work() }),
    "POST /api/ticket/open": async ({ context }) => {
      try {
        const { number, opener } = parseTicketOpenRequest(await readBody(context.request));
        const ticket = await tickets.view(number);
        if ("problem" in ticket) return { status: 502, error: ticket.problem };
        if (ticket.url === null) return { body: { problem: `${ticket.ref} has no web address to open` } };
        return { body: await openers.open(opener, { ref: ticket.ref, title: ticket.title, url: ticket.url }) };
      } catch (error) {
        if (error instanceof ControlRouteError) return { status: error.status, error: error.name, message: error.message };
        throw error;
      }
    },
  };
}
