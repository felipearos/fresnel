/**
 * The rows `claude-accounts-routes.ts` answers on the local server (#350): each still on the chain.
 */
import { FALL_THROUGH, type RouteWorld } from "./route-table";

export const claudeAccountsGroup = {
  "GET /api/claude-accounts": FALL_THROUGH,
  "POST /api/claude-accounts": FALL_THROUGH,
} as const satisfies Partial<RouteWorld>;
