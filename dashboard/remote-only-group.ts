/**
 * The rows only the hosted function (`remote/handler.ts`) serves (#350).
 * The local chain still answers each today (its 404, or the intake routes'
 * own answer), so each falls through, not `NOT_SERVED`, until it is retired.
 */
import { FALL_THROUGH, type RouteWorld } from "./route-table";

export const remoteOnlyGroup = {
  "GET /api/bridge": FALL_THROUGH,
  "GET /api/versions": FALL_THROUGH,
  "GET /api/intake/metrics": FALL_THROUGH,
  "GET /api/intake/session": FALL_THROUGH,
  "POST /api/intake/login": FALL_THROUGH,
  "POST /api/intake/logout": FALL_THROUGH,
  "GET /api/commands/<id>": FALL_THROUGH,
} as const satisfies Partial<RouteWorld>;
