/**
 * The lineup rows through the composed local server (#352): a table row is
 * the registry's, handed to the editor; everything else under the prefix
 * (an off-table sub-path, a method its path does not serve) still reaches
 * the editor, so it answers its own 404 and 405, not the dispatcher's.
 */
import { describe, expect, it, vi } from "vitest";

import { createHandler as createLineupHandler, ROUTES as LINEUP_ROUTES } from "../lineup/server";
import { coderRoster, type Clock, type RuntimeSnapshot } from "./contracts";
import { ROUTE_TABLE, routeIdOf } from "./route-table";
import { createHandler } from "./server";

const runtime: RuntimeSnapshot = { roster: coderRoster("ralph"), loops: [], reconciliation: { orphaned: [], prunable: [] } };
const clock = (): Clock => ({ nowMs: 0 });
const ask = (handler: (request: Request) => Promise<Response>, path: string, method = "GET") =>
  handler(new Request(`http://127.0.0.1${path}`, { method, headers: { "sec-fetch-site": "same-origin" } }));

describe("the lineup rows on the local server", () => {
  it("hands table rows, off-table sub-paths and unserved methods to the editor", async () => {
    const lineup = vi.fn(async () => new Response("lineup"));
    const handler = createHandler({ adapter: { read: async () => runtime }, shell: "<html></html>", clock, lineup });
    for (const [path, method] of [
      ["/api/roots", "GET"],
      ["/api/lineup/save", "POST"],
      ["/api/lineup/nope", "GET"],
      ["/api/roots", "HEAD"],
      ["/api/lineup/save", "DELETE"],
    ] as const) {
      const response = await ask(handler, path, method);
      if (method !== "HEAD") expect(await response.text(), `${method} ${path}`).toBe("lineup");
    }
    expect(lineup).toHaveBeenCalledTimes(5);
  });

  it("has a table row for every route of the editor", () => {
    // The editor is handed requests the table lacks, so a route it alone knows
    // would answer here and be missing from the preview, the demo and the remote.
    const ids: string[] = ROUTE_TABLE.map(routeIdOf);
    for (const [path, method] of Object.entries(LINEUP_ROUTES)) expect(ids).toContain(`${method} ${path}`);
  });

  it("answers the editor's own 404 and 405 with the real editor mounted", async () => {
    const editor = createLineupHandler({
      adapter: {
        roots: [],
        read: async () => {
          throw new Error("not in this test");
        },
      } as never,
    });
    const handler = createHandler({ adapter: { read: async () => runtime }, shell: "<html></html>", clock, lineup: editor });
    const offTable = await ask(handler, "/api/lineup/nope");
    expect(offTable.status).toBe(404);
    expect(await offTable.json()).toMatchObject({ error: "LineupRequestError" });
    const wrongMethod = await ask(handler, "/api/roots", "DELETE");
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get("allow")).toBe("GET");
    const roots = await ask(handler, "/api/roots");
    expect(await roots.json()).toEqual({ roots: [] });
  });
});
