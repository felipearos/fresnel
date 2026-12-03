import { describe, expect, it, vi } from "vitest";

import type { PullDetailAdapter } from "./pull-detail-adapter";
import { handlePullDetailRoute, PULL_DIFF_PATH, PULL_PATH } from "./pull-detail-routes";
import type { TicketDetailAdapter } from "./ticket-detail-adapter";
import { handleTicketDetailRoute, TICKET_PATH } from "./ticket-detail-routes";

const get = (path: string, method = "GET") => new Request(`http://local${path}`, { method });

describe("the side panel's detail routes", () => {
  const pulls: PullDetailAdapter = {
    view: vi.fn(async (number: number) => (number === 404 ? { problem: "no pull requests found" } : ({ number } as never))),
    diff: vi.fn(async (number: number) => ({ number, diff: "", truncated: false, problem: null })),
  };
  const tickets: TicketDetailAdapter = {
    view: vi.fn(async (number: number) => (number === 404 ? { problem: "not found" } : ({ number } as never))),
  };

  it("answers a PR, its patch and a ticket by number, GET only", async () => {
    expect(await (await handlePullDetailRoute(get(`${PULL_PATH}?number=7`), PULL_PATH, pulls))!.json()).toEqual({ number: 7 });
    expect((await (await handlePullDetailRoute(get(`${PULL_DIFF_PATH}?number=7`), PULL_DIFF_PATH, pulls))!.json()).number).toBe(7);
    expect(await (await handleTicketDetailRoute(get(`${TICKET_PATH}?number=3`), TICKET_PATH, tickets))!.json()).toEqual({ number: 3 });
    expect((await handlePullDetailRoute(get(`${PULL_PATH}?number=7`, "POST"), PULL_PATH, pulls))!.status).toBe(405);
    expect((await handleTicketDetailRoute(get(`${TICKET_PATH}?number=7`, "POST"), TICKET_PATH, tickets))!.status).toBe(405);
  });

  it("refuses a number that is not one, and answers a failed read as 502", async () => {
    for (const raw of ["", "0", "-1", "1e3", "abc", "12345678901"]) {
      expect((await handlePullDetailRoute(get(`${PULL_PATH}?number=${raw}`), PULL_PATH, pulls))!.status, raw).toBe(400);
      expect((await handleTicketDetailRoute(get(`${TICKET_PATH}?number=${raw}`), TICKET_PATH, tickets))!.status, raw).toBe(400);
    }
    const failed = await handlePullDetailRoute(get(`${PULL_PATH}?number=404`), PULL_PATH, pulls);
    expect(failed!.status).toBe(502);
    expect(await failed!.json()).toEqual({ error: "no pull requests found" });
    expect((await handleTicketDetailRoute(get(`${TICKET_PATH}?number=404`), TICKET_PATH, tickets))!.status).toBe(502);
  });

  it("leaves every other path to the next route", async () => {
    expect(await handlePullDetailRoute(get("/api/pulls"), "/api/pulls", pulls)).toBeNull();
    expect(await handleTicketDetailRoute(get("/api/tickets"), "/api/tickets", tickets)).toBeNull();
  });
});
