/**
 * The rows `project-sleep-routes.ts` answers on the local server (#350): each still on the chain.
 */
import { FALL_THROUGH, type RouteWorld } from "./route-table";

export const projectSleepGroup = {
  "GET /api/sleep": FALL_THROUGH,
  "POST /api/sleep": FALL_THROUGH,
} as const satisfies Partial<RouteWorld>;
