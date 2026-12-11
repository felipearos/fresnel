/**
 * The rows `server.ts` answers itself (#350): the snapshot and derived reads,
 * the stream and the output. Each is still on the chain.
 */
import { FALL_THROUGH, type RouteWorld } from "./route-table";

export const serverGroup = {
  "GET /api/dashboard": FALL_THROUGH,
  "GET /api/loops": FALL_THROUGH,
  "GET /api/stream": FALL_THROUGH,
  "GET /api/ownership": FALL_THROUGH,
  "GET /api/frontier": FALL_THROUGH,
  "GET /api/controls": FALL_THROUGH,
  "GET /api/loops/<loop>": FALL_THROUGH,
  "GET /api/loops/<loop>/control": FALL_THROUGH,
  "GET /api/loops/<loop>/output": FALL_THROUGH,
  "GET /api/usage": FALL_THROUGH,
  "GET /api/projects/health": FALL_THROUGH,
} as const satisfies Partial<RouteWorld>;
