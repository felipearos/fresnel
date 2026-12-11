/**
 * The one row `server.ts` still answers itself (#350): the projects' health.
 * The snapshot and derived reads, the stream and the output are decided by
 * their own groups (#354); this one stays on the chain until its ticket moves it.
 */
import { FALL_THROUGH, type RouteWorld } from "./route-table";

export const serverGroup = {
  "GET /api/projects/health": FALL_THROUGH,
} as const satisfies Partial<RouteWorld>;
