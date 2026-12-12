/**
 * The rows only the hosted function (`remote/handler.ts`) serves (#350).
 * The local server answers them as it does any path it does not serve: a
 * read is its generic 404, a write its GET-only 405.
 * The intake metrics and session rows are hosted-only by policy too, but the
 * local server answers them, so the intake group holds them (#352).
 */
import { NOT_SERVED, type RouteWorld } from "./route-table";

export const remoteOnlyGroup = {
  "GET /api/bridge": NOT_SERVED,
  "GET /api/versions": NOT_SERVED,
  "POST /api/intake/login": NOT_SERVED,
  "POST /api/intake/logout": NOT_SERVED,
  "GET /api/commands/<id>": NOT_SERVED,
} as const satisfies Partial<RouteWorld>;
