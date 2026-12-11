/**
 * The rows `records-routes.ts` answers on the local server (#350): each still on the chain.
 */
import { FALL_THROUGH, type RouteWorld } from "./route-table";

export const recordsGroup = {
  "POST /api/notifications/read": FALL_THROUGH,
  "GET /api/loops/<loop>/history": FALL_THROUGH,
  "GET /api/loops/<loop>/notifications": FALL_THROUGH,
  "GET /api/notifications": FALL_THROUGH,
} as const satisfies Partial<RouteWorld>;
