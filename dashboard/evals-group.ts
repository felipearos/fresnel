/**
 * The rows `evals-routes.ts` answers on the local server (#350): each still on the chain.
 */
import { FALL_THROUGH, type RouteWorld } from "./route-table";

export const evalsGroup = {
  "POST /api/evals/start": FALL_THROUGH,
  "POST /api/evals/stop": FALL_THROUGH,
  "POST /api/evals/set/add": FALL_THROUGH,
  "POST /api/evals/set/edit": FALL_THROUGH,
  "POST /api/evals/set/retire": FALL_THROUGH,
  "POST /api/evals/set/check": FALL_THROUGH,
  "POST /api/evals/set/keep": FALL_THROUGH,
  "POST /api/evals/inbox/add": FALL_THROUGH,
  "POST /api/evals/inbox/start": FALL_THROUGH,
  "POST /api/evals/inbox/dismiss": FALL_THROUGH,
  "POST /api/evals/improve/propose": FALL_THROUGH,
  "POST /api/evals/set/calibrate": FALL_THROUGH,
  "POST /api/evals/proposals/open-pr": FALL_THROUGH,
  "GET /api/evals": FALL_THROUGH,
  "GET /api/evals/patches": FALL_THROUGH,
  "GET /api/evals/patch": FALL_THROUGH,
  "GET /api/evals/set": FALL_THROUGH,
  "GET /api/evals/suggestions": FALL_THROUGH,
  "GET /api/evals/inbox": FALL_THROUGH,
  "GET /api/evals/proposals": FALL_THROUGH,
  "GET /api/evals/set/case": FALL_THROUGH,
} as const satisfies Partial<RouteWorld>;
