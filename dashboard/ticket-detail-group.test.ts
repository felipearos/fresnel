/**
 * The side panel's ticket tab through the composed local server (#351): the
 * registry's `ticket-detail-group.ts` answers `GET /api/ticket` under a
 * project's scope, as its old route module did.
 */
import { describe, expect, it, vi } from "vitest";

import { createHandler, type ProjectScope } from "./server";
import type { TicketDetailAdapter } from "./ticket-detail-adapter";

const PROJECT = "alpha";

const tickets: TicketDetailAdapter = {
  view: vi.fn(async (number: number) => (number === 404 ? { problem: "not found" } : ({ number } as never))),
};

/** The local dashboard with one project whose only reader is the ticket adapter. */
function machine() {
  const scope: ProjectScope = {
    project: { id: PROJECT, path: "/nonexistent/ticket-detail/alpha", addedAt: "2026-10-01T00:00:00.000Z", source: "local" },
    adapter: {
      read: async () => {
        throw new Error("not in this test");
      },
    },
    tickets,
  };
  return createHandler({ projects: () => [scope], shell: "<html>shell</html>" });
}

const local = machine();

/** `/api/ticket?…` asked as the project's `/api/p/<project>/ticket?…`, as the page asks it. */
const send = (query: string, method = "GET"): Promise<Response> =>
  local(
    new Request(`http://127.0.0.1/api/p/${PROJECT}/ticket${query}`, {
      method,
      headers: { "sec-fetch-site": "same-origin", ...(method === "GET" ? {} : { "content-type": "application/json" }) },
      ...(method === "GET" ? {} : { body: "{}" }),
    }),
  );

describe("the side panel's ticket tab, through the local server", () => {
  it("answers a ticket by number, GET only", async () => {
    const view = await send("?number=3");
    expect(view.status).toBe(200);
    expect(await view.json()).toEqual({ number: 3 });
    expect((await send("?number=7", "POST")).status).toBe(405);
  });

  it("refuses a number that is not one, and answers a failed read as 502", async () => {
    for (const raw of ["", "0", "-1", "1e3", "abc", "12345678901"]) {
      expect((await send(`?number=${raw}`)).status, raw).toBe(400);
    }
    expect((await send("?number=404")).status).toBe(502);
  });
});

describe("a project with none of the seven small features' adapters (#351)", () => {
  // A group without its dependency decides NOT_SERVED, so its paths are
  // refused as any path nothing serves: a read is the generic 404, a write the
  // GET-only 405.
  const bare = createHandler({
    projects: () => [
      {
        project: { id: PROJECT, path: "/nonexistent/ticket-detail/alpha", addedAt: "2026-10-01T00:00:00.000Z", source: "local" },
        adapter: {
          read: async () => {
            throw new Error("not in this test");
          },
        },
      },
    ],
    shell: "<html>shell</html>",
  });

  it.each([
    ["GET", "/ticket?number=3"],
    ["GET", "/jav"],
    ["POST", "/jav/save"],
    ["POST", "/sleep"],
    ["POST", "/claude-accounts"],
    ["POST", "/connectors/save"],
    ["POST", "/learnings/file"],
    ["POST", "/doctor"],
  ])("refuses %s %s as a path nothing serves", async (method, path) => {
    const response = await bare(
      new Request(`http://127.0.0.1/api/p/${PROJECT}${path}`, {
        method,
        headers: { "sec-fetch-site": "same-origin", ...(method === "GET" ? {} : { "content-type": "application/json" }) },
        ...(method === "GET" ? {} : { body: "{}" }),
      }),
    );
    if (method === "GET") {
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "not found" });
    } else {
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET");
      expect(await response.text()).toBe("method not allowed");
    }
  });
});
