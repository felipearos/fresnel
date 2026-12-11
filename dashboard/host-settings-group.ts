/**
 * The rows `host-settings-routes.ts` answers on the local server (#350): each still on the chain.
 */
import { FALL_THROUGH, type RouteWorld } from "./route-table";

export const hostSettingsGroup = {
  "GET /api/host-settings": FALL_THROUGH,
  "POST /api/host-settings": FALL_THROUGH,
} as const satisfies Partial<RouteWorld>;
