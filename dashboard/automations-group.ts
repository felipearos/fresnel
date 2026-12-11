/**
 * The rows `automations-routes.ts` answers on the local server (#350): each still on the chain.
 */
import { FALL_THROUGH, type RouteWorld } from "./route-table";

export const automationsGroup = {
  "GET /api/automations": FALL_THROUGH,
  "POST /api/automations": FALL_THROUGH,
  "POST /api/automations/remove": FALL_THROUGH,
  "POST /api/automations/enabled": FALL_THROUGH,
  "POST /api/automations/run": FALL_THROUGH,
} as const satisfies Partial<RouteWorld>;
