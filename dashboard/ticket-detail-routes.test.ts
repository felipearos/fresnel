import { describe, expect, it, vi } from "vitest";

import type { TicketDetailAdapter } from "./ticket-detail-adapter";
import { handleTicketDetailRoute, TICKET_PATH } from "./ticket-detail-routes";

const get = (path: string, method = "GET") => new Request(`http://local${path}`, { method });

describe("the side panel's ticket route", () => {
  const tickets: TicketDetailAdapter = {
    view: vi.fn(async (number: number) => (number === 404 ? { problem: "not found" } : ({ number } as never))),
  };

  it("answers a ticket by number, GET only", async () => {
    expect(await (await handleTicketDetailRoute(get(`${TICKET_PATH}?number=3`), TICKET_PATH, tickets))!.json()).toEqual({ number: 3 });
    expect((await handleTicketDetailRoute(get(`${TICKET_PATH}?number=7`, "POST"), TICKET_PATH, tickets))!.status).toBe(405);
  });

  it("refuses a number that is not one, and answers a failed read as 502", async () => {
    for (const raw of ["", "0", "-1", "1e3", "abc", "12345678901"]) {
      expect((await handleTicketDetailRoute(get(`${TICKET_PATH}?number=${raw}`), TICKET_PATH, tickets))!.status, raw).toBe(400);
    }
    expect((await handleTicketDetailRoute(get(`${TICKET_PATH}?number=404`), TICKET_PATH, tickets))!.status).toBe(502);
  });

  it("leaves every other path to the next route", async () => {
    expect(await handleTicketDetailRoute(get("/api/tickets"), "/api/tickets", tickets)).toBeNull();
  });
});
