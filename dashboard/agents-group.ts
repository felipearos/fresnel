/**
 * The Settings rows `agents-routes.ts` answers on the local server (#350):
 * each still on the chain. The roster's rows are `agents-roster-group.ts`'s.
 */
import { FALL_THROUGH, type RouteWorld } from "./route-table";

export const agentsGroup = {
  "POST /api/settings/project": FALL_THROUGH,
  "GET /api/settings": FALL_THROUGH,
  "GET /api/settings/prompts": FALL_THROUGH,
  "GET /api/reviewer": FALL_THROUGH,
  "GET /api/settings/gates/run": FALL_THROUGH,
  "POST /api/settings/gates/run": FALL_THROUGH,
  "POST /api/settings/gates/stop": FALL_THROUGH,
  "GET /api/settings/suggestions": FALL_THROUGH,
  "POST /api/settings/worktrees": FALL_THROUGH,
  "GET /api/settings/worktrees/check": FALL_THROUGH,
  "POST /api/settings/worktrees/cleanup": FALL_THROUGH,
  "POST /api/settings/connector": FALL_THROUGH,
} as const satisfies Partial<RouteWorld>;
