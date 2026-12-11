/**
 * The rows `onboarding-routes.ts` answers on the local server (#350): each still on the chain.
 */
import { FALL_THROUGH, type RouteWorld } from "./route-table";

export const onboardingGroup = {
  "GET /api/setup": FALL_THROUGH,
  "POST /api/setup": FALL_THROUGH,
  "GET /api/setup/defaults": FALL_THROUGH,
  "POST /api/setup/validate": FALL_THROUGH,
  "POST /api/setup/tracker/test": FALL_THROUGH,
  "POST /api/setup/tracker/save": FALL_THROUGH,
  "POST /api/setup/tracker/remove": FALL_THROUGH,
  "POST /api/setup/secrets/test": FALL_THROUGH,
  "GET /api/projects": FALL_THROUGH,
  "POST /api/projects": FALL_THROUGH,
  "POST /api/projects/pick-folder": FALL_THROUGH,
  "GET /api/github/repos": FALL_THROUGH,
  "GET /api/projects/sources": FALL_THROUGH,
} as const satisfies Partial<RouteWorld>;
