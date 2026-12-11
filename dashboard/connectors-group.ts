/**
 * The rows `connectors-routes.ts` answers on the local server (#350): each still on the chain.
 */
import { FALL_THROUGH, type RouteWorld } from "./route-table";

export const connectorsGroup = {
  "GET /api/connectors": FALL_THROUGH,
  "POST /api/connectors/test": FALL_THROUGH,
  "POST /api/connectors/save": FALL_THROUGH,
  "POST /api/connectors/remove": FALL_THROUGH,
} as const satisfies Partial<RouteWorld>;
