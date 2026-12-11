/**
 * The rows `intake-routes.ts` answers on the local server (#350): each still on the chain.
 */
import { FALL_THROUGH, type RouteWorld } from "./route-table";

export const intakeGroup = {
  "GET /api/intake": FALL_THROUGH,
} as const satisfies Partial<RouteWorld>;
