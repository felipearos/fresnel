/**
 * The rows `jav-routes.ts` answers on the local server (#350): each still on the chain.
 */
import { FALL_THROUGH, type RouteWorld } from "./route-table";

export const javGroup = {
  "GET /api/jav": FALL_THROUGH,
  "POST /api/jav/save": FALL_THROUGH,
} as const satisfies Partial<RouteWorld>;
