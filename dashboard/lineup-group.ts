/**
 * The lineup's rows (#350), answered by the lineup editor `server.ts` mounts
 * (`isLineupPath`). Each is still on the chain.
 */
import { FALL_THROUGH, type RouteWorld } from "./route-table";

export const lineupGroup = {
  "GET /api/lineup": FALL_THROUGH,
  "GET /api/roots": FALL_THROUGH,
  "GET /api/lineup/catalog": FALL_THROUGH,
  "GET /api/lineup/updates": FALL_THROUGH,
  "POST /api/lineup/preview": FALL_THROUGH,
  "POST /api/lineup/edit": FALL_THROUGH,
  "POST /api/lineup/save": FALL_THROUGH,
  "POST /api/lineup/updates/answer": FALL_THROUGH,
} as const satisfies Partial<RouteWorld>;
