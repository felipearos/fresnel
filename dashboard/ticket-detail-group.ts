/**
 * The rows `ticket-detail-routes.ts` answers on the local server (#350): each still on the chain.
 */
import { FALL_THROUGH, type RouteWorld } from "./route-table";

export const ticketDetailGroup = {
  "GET /api/ticket": FALL_THROUGH,
} as const satisfies Partial<RouteWorld>;
