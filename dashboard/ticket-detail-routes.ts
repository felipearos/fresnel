/**
 * The side panel's ticket tab over HTTP, local only: `GET /api/ticket?number=N`,
 * the ticket in full through the project's tracker. A thin route over
 * `ticket-detail-adapter.ts`; the remote dashboard answers it with a 403
 * (`route-table.ts`), since it runs the tracker with this machine's credentials.
 */
import type { TicketDetailAdapter } from "./ticket-detail-adapter";

export const TICKET_PATH = "/api/ticket";

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

/** The response for the ticket path, or null when the path is not it. */
export async function handleTicketDetailRoute(request: Request, pathname: string, tickets: TicketDetailAdapter): Promise<Response | null> {
  if (pathname !== TICKET_PATH) return null;
  if (request.method !== "GET") return new Response("method not allowed", { status: 405, headers: { allow: "GET" } });
  const raw = new URL(request.url).searchParams.get("number") ?? "";
  const number = /^[1-9][0-9]{0,8}$/.test(raw) ? Number(raw) : null;
  if (number === null) return json({ error: "number must be a ticket number" }, 400);
  const view = await tickets.view(number);
  return "problem" in view ? json({ error: view.problem }, 502) : json(view);
}
