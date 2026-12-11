/**
 * The rows `lifecycle-routes.ts` answers on the local server (#350): each still on the chain.
 */
import { FALL_THROUGH, type RouteWorld } from "./route-table";

export const lifecycleGroup = {
  "POST /api/start": FALL_THROUGH,
  "POST /api/restart": FALL_THROUGH,
  "POST /api/stop-now": FALL_THROUGH,
  "POST /api/resume-work": FALL_THROUGH,
  "GET /api/loops/<loop>/checkout": FALL_THROUGH,
} as const satisfies Partial<RouteWorld>;
