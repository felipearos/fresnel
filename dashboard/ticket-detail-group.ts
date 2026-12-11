/**
 * The side panel's ticket tab, local only, answered by the registry (#351):
 * `GET /api/ticket?number=N`, the ticket in full through the project's
 * tracker, over `ticket-detail-adapter.ts`. The remote dashboard answers it
 * with a 403 (`route-table.ts`), since it runs the tracker with this machine's
 * credentials. The dispatcher owns the path and the 405; a `number` that is
 * not a ticket number is a 400 refusal, and a ticket the tracker could not
 * read a 502 carrying its problem. Without an adapter the row is not served,
 * so the server answers its generic 404.
 */
import type { LocalContext } from "./local-world";
import { NOT_SERVED, type RouteWorld } from "./route-table";
import type { TicketDetailAdapter } from "./ticket-detail-adapter";

type TicketDetailRows = Pick<RouteWorld<LocalContext>, "GET /api/ticket">;

const NUMBER = /^[1-9][0-9]{0,8}$/;

export function ticketDetailGroup(tickets: TicketDetailAdapter | undefined): TicketDetailRows {
  if (tickets === undefined) return { "GET /api/ticket": NOT_SERVED };
  return {
    "GET /api/ticket": async ({ search }) => {
      const raw = search.get("number") ?? "";
      if (!NUMBER.test(raw)) return { status: 400, error: "number must be a ticket number" };
      const view = await tickets.view(Number(raw));
      // A ticket the tracker could not read carries only its problem: an upstream failure.
      return "problem" in view ? { status: 502, error: view.problem } : { body: view };
    },
  };
}
