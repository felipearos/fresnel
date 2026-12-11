import { describe, expect, it } from "vitest";
import type { ControlResult, DashboardOverview, PullDetailView } from "./contracts";
import {
  FALL_THROUGH,
  NOT_SERVED,
  ROUTE_TABLE,
  dispatchRoute,
  routeIdOf,
  type NotJson,
  type RouteId,
  type RouteIdOfKind,
  type RouteResponse,
  type RouteWorld,
} from "./route-table";

/** Every row of the real table decided the same way, to override a few. */
const worldOf = (decision: typeof FALL_THROUGH | typeof NOT_SERVED): RouteWorld<{ who: string }> =>
  Object.fromEntries(ROUTE_TABLE.map((entry) => [routeIdOf(entry), decision])) as RouteWorld<{ who: string }>;

const request = (method: string, unscopedPath: string, search = "", scope: "global" | "project" = "project") => ({
  method,
  unscopedPath,
  scope,
  search: new URLSearchParams(search),
  context: { who: "test" },
});

describe("route registry identities", () => {
  it("gives every row a distinct identity in the table's spelling", () => {
    const ids = ROUTE_TABLE.map(routeIdOf);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("GET /api/loops/<loop>/output");
    expect(ids).toContain("POST /api/control");
  });

  it("types RouteId as a closed union and names every row's answer", () => {
    const known: RouteId = "GET /api/pull";
    // @ts-expect-error -- not a row of the table
    const unknown: RouteId = "GET /api/nope";
    const named: RouteResponse<"GET /api/pull"> = {} as PullDetailView;
    const command: RouteResponse<"POST /api/control"> = {} as ControlResult;
    const overview: RouteResponse<"GET /api/loops"> = {} as DashboardOverview;
    const stream: RouteResponse<"GET /api/stream"> = {} as NotJson;
    expect([known, unknown, named, command, overview, stream]).toHaveLength(6);
  });

  it("types RouteIdOfKind as exactly the rows of that policy kind", () => {
    // A Record literal must name every key and no other: a row added to or
    // dropped from the kind is a compile error here.
    const remoteOnly: Record<RouteIdOfKind<"remote-only">, true> = {
      "GET /api/bridge": true,
      "GET /api/versions": true,
      "GET /api/intake/metrics": true,
      "GET /api/intake/session": true,
      "POST /api/intake/login": true,
      "POST /api/intake/logout": true,
      "GET /api/commands/<id>": true,
    };
    // @ts-expect-error -- the dashboard read is a snapshot row, not remote-only
    const notRemoteOnly: RouteIdOfKind<"remote-only"> = "GET /api/dashboard";
    expect(Object.keys(remoteOnly)).toHaveLength(7);
    expect(notRemoteOnly).toBe("GET /api/dashboard");
  });
});

describe("dispatchRoute", () => {
  it("hands a handler's raw Response back as it is", async () => {
    const response = new Response("raw body", { status: 203 });
    const world: RouteWorld<{ who: string }> = {
      ...worldOf(FALL_THROUGH),
      "GET /api/stream": () => ({ raw: response }),
    };
    const result = await dispatchRoute(world, request("GET", "/api/stream"));
    expect(result.kind).toBe("raw");
    if (result.kind !== "raw") throw new Error("expected raw");
    expect(result.response).toBe(response);
  });

  it("decodes segments and resolves the loop from the path", async () => {
    const world: RouteWorld<{ who: string }> = {
      ...worldOf(FALL_THROUGH),
      // The output row is not JSON, so the handler answers a string.
      "GET /api/loops/<loop>/output": ({ params, loop }) => ({ body: JSON.stringify({ params, loop }) }),
    };
    const result = await dispatchRoute(world, request("GET", "/api/loops/a%20b/output"));
    expect(result).toEqual({ kind: "answer", status: 200, headers: {}, body: JSON.stringify({ params: { loop: "a b" }, loop: "a b" }) });
  });

  it("resolves the loop from the query on a `?loop=` row", async () => {
    const result = await dispatchRoute(worldOf(FALL_THROUGH), request("GET", "/api/lineup", "loop=rico"));
    expect(result).toMatchObject({ kind: "fall-through", loop: "rico", params: {} });
    if (result.kind !== "fall-through") throw new Error("expected fall-through");
    expect(routeIdOf(result.row)).toBe("GET /api/lineup");
  });

  it("returns a fall-through decision as a fall-through, not an answer", async () => {
    const result = await dispatchRoute(worldOf(FALL_THROUGH), request("GET", "/api/loops/x/history"));
    expect(result.kind).toBe("fall-through");
    if (result.kind !== "fall-through") throw new Error("expected fall-through");
    expect(routeIdOf(result.row)).toBe("GET /api/loops/<loop>/history");
    expect(result.params).toEqual({ loop: "x" });
    expect(result.loop).toBe("x");
  });

  it("answers 405 with the path's kept methods in table order", async () => {
    const all = await dispatchRoute(worldOf(FALL_THROUGH), request("PUT", "/api/chat/abc"));
    expect(all).toEqual({ kind: "answer", status: 405, headers: { allow: "GET, DELETE" }, body: "method not allowed" });
    // A row the world does not serve drops out of `allow`, and its method is a 405 too.
    const world: RouteWorld<{ who: string }> = { ...worldOf(FALL_THROUGH), "DELETE /api/chat/<id>": NOT_SERVED };
    const kept = await dispatchRoute(world, request("DELETE", "/api/chat/abc"));
    expect(kept).toEqual({ kind: "answer", status: 405, headers: { allow: "GET" }, body: "method not allowed" });
  });

  it("drops unserved rows before decoding, so a malformed escape there is not-found", async () => {
    const result = await dispatchRoute(worldOf(NOT_SERVED), request("GET", "/api/loops/%E0%A4%A/output"));
    expect(result).toEqual({ kind: "not-found" });
    // On a served path the decoder's error reaches the caller, as matchRoute throws it.
    await expect(dispatchRoute(worldOf(FALL_THROUGH), request("GET", "/api/loops/%E0%A4%A/output"))).rejects.toThrow(URIError);
  });

  it("answers not-found for a path no row matches, and keeps scopes apart", async () => {
    expect(await dispatchRoute(worldOf(FALL_THROUGH), request("GET", "/api/nope"))).toEqual({ kind: "not-found" });
    expect(await dispatchRoute(worldOf(FALL_THROUGH), request("GET", "/api/dashboard", "", "global"))).toEqual({ kind: "not-found" });
  });

  it("calls the handler with the world's context and defaults the status to 200", async () => {
    const world: RouteWorld<{ who: string }> = {
      ...worldOf(NOT_SERVED),
      "POST /api/control": async ({ context, row }) => ({
        headers: { "x-who": context.who, "x-row": routeIdOf(row) },
        body: {} as ControlResult,
      }),
    };
    const result = await dispatchRoute(world, request("POST", "/api/control"));
    expect(result).toEqual({ kind: "answer", status: 200, headers: { "x-who": "test", "x-row": "POST /api/control" }, body: {} });
  });

  it("passes a handler's own status through", async () => {
    const world: RouteWorld<{ who: string }> = {
      ...worldOf(NOT_SERVED),
      "GET /api/pull": () => ({ status: 404, body: {} as PullDetailView }),
    };
    expect(await dispatchRoute(world, request("GET", "/api/pull"))).toMatchObject({ kind: "answer", status: 404 });
  });

  it("answers a refusal as `{ error }` on a named row, whatever the row's body type", async () => {
    const world: RouteWorld<{ who: string }> = {
      ...worldOf(NOT_SERVED),
      "GET /api/pull": () => ({ status: 400, error: "number must be a pull request number" }),
      "GET /api/pull/diff": async () => ({ status: 502, headers: { "x-why": "gh" }, error: "gh failed" }),
    };
    expect(await dispatchRoute(world, request("GET", "/api/pull"))).toEqual({
      kind: "answer",
      status: 400,
      headers: {},
      body: { error: "number must be a pull request number" },
    });
    expect(await dispatchRoute(world, request("GET", "/api/pull/diff"))).toEqual({
      kind: "answer",
      status: 502,
      headers: { "x-why": "gh" },
      body: { error: "gh failed" },
    });
  });

  it("answers a refusal that carries a message as `{ error, message }`", async () => {
    const world: RouteWorld<{ who: string }> = {
      ...worldOf(NOT_SERVED),
      "POST /api/control": async () => ({ status: 404, error: "UnknownLoop", message: "no loop 'ghost' in the roster" }),
    };
    expect(await dispatchRoute(world, request("POST", "/api/control"))).toEqual({
      kind: "answer",
      status: 404,
      headers: {},
      body: { error: "UnknownLoop", message: "no loop 'ghost' in the roster" },
    });
  });

  it("answers a refusal's message beside its error, and no message key without one", async () => {
    const world: RouteWorld<{ who: string }> = {
      ...worldOf(NOT_SERVED),
      "GET /api/pull": () => ({ status: 400, error: "invalid", message: "number must be a pull request number" }),
      "GET /api/pull/diff": () => ({ status: 400, error: "invalid" }),
    };
    expect(await dispatchRoute(world, request("GET", "/api/pull"))).toEqual({
      kind: "answer",
      status: 400,
      headers: {},
      body: { error: "invalid", message: "number must be a pull request number" },
    });
    const bare = await dispatchRoute(world, request("GET", "/api/pull/diff"));
    expect(bare).toEqual({ kind: "answer", status: 400, headers: {}, body: { error: "invalid" } });
    expect(Object.keys((bare as { body: object }).body)).toEqual(["error"]);
  });

  it("answers a refusal with a message as `{ error, message }`, and one without as `{ error }` only", async () => {
    const world: RouteWorld<{ who: string }> = {
      ...worldOf(NOT_SERVED),
      "GET /api/evals/patch": () => ({ status: 404, error: "NoPatch", message: "no such trial" }),
      "GET /api/evals/set/case": () => ({ status: 400, error: "ControlRequestError" }),
    };
    expect(await dispatchRoute(world, request("GET", "/api/evals/patch"))).toEqual({
      kind: "answer",
      status: 404,
      headers: {},
      body: { error: "NoPatch", message: "no such trial" },
    });
    expect(await dispatchRoute(world, request("GET", "/api/evals/set/case"))).toEqual({
      kind: "answer",
      status: 400,
      headers: {},
      body: { error: "ControlRequestError" },
    });
  });
});

describe("RouteWorld at compile time", () => {
  it("refuses a world missing a row and a row's wrong body", () => {
    const { "GET /api/pull": _dropped, ...missing } = worldOf(FALL_THROUGH);
    // @ts-expect-error -- "GET /api/pull" has no decision
    const incomplete: RouteWorld<{ who: string }> = missing;
    const wrongBody: RouteWorld<{ who: string }> = {
      ...worldOf(FALL_THROUGH),
      // @ts-expect-error -- GET /api/pull answers a PullDetailView
      "GET /api/pull": () => ({ body: { nope: 1 } }),
      // @ts-expect-error -- GET /api/pull/diff answers a PullDiffView
      "GET /api/pull/diff": () => ({ body: { nope: 1 } }),
      // @ts-expect-error -- POST /api/control answers a ControlResult
      "POST /api/control": () => ({ body: { nope: 1 } }),
      // @ts-expect-error -- GET /api/stream answers no JSON: a string, a stream or no body
      "GET /api/stream": () => ({ body: { nope: 1 } }),
    };
    expect([_dropped, incomplete, wrongBody]).toHaveLength(3);
  });
});

describe("a world built at runtime", () => {
  it("reads a row it lacks as not served, not as a crash", async () => {
    const { "GET /api/pull": _dropped, ...rest } = worldOf(FALL_THROUGH);
    const partial = rest as unknown as RouteWorld<{ who: string }>;
    expect(await dispatchRoute(partial, request("GET", "/api/pull"))).toEqual({ kind: "not-found" });
    expect(_dropped).toBe(FALL_THROUGH);
  });
});
