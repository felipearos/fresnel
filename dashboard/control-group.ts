/**
 * The rows `control-routes.ts` answers on the local server (#350): each still on the chain.
 */
import { FALL_THROUGH, type RouteWorld } from "./route-table";

export const controlGroup = {
  "POST /api/control": FALL_THROUGH,
} as const satisfies Partial<RouteWorld>;
