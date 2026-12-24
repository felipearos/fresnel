/**
 * The side panel's PR tab through the composed local server (#350): the
 * registry's `pull-detail-group.ts` answers `GET /api/pull` and
 * `GET /api/pull/diff` under a project's scope.
 */
import { describe, expect, it, vi } from "vitest";

import type { PullDetailAdapter } from "./pull-detail-adapter";
import { createHandler, type ProjectScope } from "./server";

const PROJECT = "alpha";

const pulls: PullDetailAdapter = {
  view: vi.fn(async (number: number) => (number === 404 ? { problem: "no pull requests found" } : ({ number } as never))),
  diff: vi.fn(async (number: number) => (number === 404 ? { problem: "HTTP 403: rate limit" } : { number, diff: "", truncated: false })),
};

/** Another repository of the project, whose pull requests share home's numbers. */
const web: PullDetailAdapter = {
  view: vi.fn(async (number: number) => ({ number, title: "web's" }) as never),
  diff: vi.fn(async (number: number) => ({ number, diff: "web's", truncated: false })),
};

/** The local dashboard with one project whose only reader is the PR adapter. */
function machine() {
  const scope: ProjectScope = {
    project: { id: PROJECT, path: "/nonexistent/pull-detail/alpha", addedAt: "2026-10-01T00:00:00.000Z", source: "local" },
    adapter: {
      read: async () => {
        throw new Error("not in this test");
      },
    },
    pulls,
    pullsOf: (repo) => (repo === "web" ? web : null),
  };
  return createHandler({ projects: () => [scope], shell: "<html>shell</html>" });
}

const local = machine();

/** `/api/x` asked as the project's `/api/p/<project>/x`, as the page asks it. */
const send = (path: string, method = "GET"): Promise<Response> =>
  local(
    new Request(`http://127.0.0.1/api/p/${PROJECT}${path.slice("/api".length)}`, {
      method,
      headers: { "sec-fetch-site": "same-origin", ...(method === "GET" ? {} : { "content-type": "application/json" }) },
      ...(method === "GET" ? {} : { body: "{}" }),
    }),
  );

describe("the side panel's PR tab, through the local server", () => {
  it("answers a PR and its patch by number, as JSON nobody caches", async () => {
    const view = await send("/api/pull?number=7");
    expect(view.status).toBe(200);
    expect(view.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(view.headers.get("cache-control")).toBe("no-store");
    expect(await view.json()).toEqual({ number: 7 });

    const diff = await send("/api/pull/diff?number=7");
    expect(diff.status).toBe(200);
    expect(diff.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(diff.headers.get("cache-control")).toBe("no-store");
    expect(await diff.json()).toEqual({ number: 7, diff: "", truncated: false });
  });

  it("answers the same number of another repository from that repository (#925)", async () => {
    expect(await (await send("/api/pull?number=7&repo=web")).json()).toEqual({ number: 7, title: "web's" });
    expect(await (await send("/api/pull/diff?number=7&repo=web")).json()).toEqual({ number: 7, diff: "web's", truncated: false });
    expect(await (await send("/api/pull?number=7")).json()).toEqual({ number: 7 });
  });

  it("answers 404 for a repository the project does not have, never home's pull request", async () => {
    for (const path of ["/api/pull", "/api/pull/diff"]) {
      for (const repo of ["docs", ""]) {
        const response = await send(`${path}?number=7&repo=${repo}`);
        expect(response.status, `${path} ${repo}`).toBe(404);
        expect(await response.json()).toEqual({ error: "this project has no such repository" });
      }
    }
  });

  it("refuses a number that is not one", async () => {
    for (const raw of ["", "0", "-1", "1e3", "abc", "12345678901"]) {
      for (const path of ["/api/pull", "/api/pull/diff"]) {
        const response = await send(`${path}?number=${raw}`);
        expect(response.status, `${path} ${raw}`).toBe(400);
        expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
        expect(await response.json()).toEqual({ error: "number must be a pull request number" });
      }
    }
  });

  it("answers GET only", async () => {
    for (const path of ["/api/pull", "/api/pull/diff"]) {
      const response = await send(`${path}?number=7`, "POST");
      expect(response.status, path).toBe(405);
      expect(response.headers.get("allow")).toBe("GET");
      expect(await response.text()).toBe("method not allowed");
    }
  });

  it("answers a PR gh could not read as 502 with its problem", async () => {
    const failed = await send("/api/pull?number=404");
    expect(failed.status).toBe(502);
    expect(failed.headers.get("cache-control")).toBe("no-store");
    expect(await failed.json()).toEqual({ error: "no pull requests found" });
  });

  it("answers a patch gh could not read as 502 with its problem, never as an empty patch", async () => {
    const failed = await send("/api/pull/diff?number=404");
    expect(failed.status).toBe(502);
    expect(failed.headers.get("cache-control")).toBe("no-store");
    expect(await failed.json()).toEqual({ error: "HTTP 403: rate limit" });
  });
});
