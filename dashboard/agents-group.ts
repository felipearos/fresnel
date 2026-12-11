/**
 * The rows `agents-routes.ts` answers on the local server (#350): each still on the chain.
 */
import { FALL_THROUGH, type RouteWorld } from "./route-table";

export const agentsGroup = {
  "POST /api/agents/start": FALL_THROUGH,
  "POST /api/settings/project": FALL_THROUGH,
  "GET /api/agents": FALL_THROUGH,
  "POST /api/agents": FALL_THROUGH,
  "GET /api/settings": FALL_THROUGH,
  "GET /api/settings/prompts": FALL_THROUGH,
  "GET /api/sentinel": FALL_THROUGH,
  "GET /api/agents/guide": FALL_THROUGH,
  "GET /api/agents/preflight": FALL_THROUGH,
  "GET /api/agents/progress": FALL_THROUGH,
  "GET /api/agents/verifier": FALL_THROUGH,
  "POST /api/agents/verifier": FALL_THROUGH,
  "GET /api/agents/sentinel": FALL_THROUGH,
  "POST /api/agents/sentinel": FALL_THROUGH,
  "GET /api/agents/reviewer": FALL_THROUGH,
  "POST /api/agents/reviewer": FALL_THROUGH,
  "GET /api/settings/gates/run": FALL_THROUGH,
  "POST /api/settings/gates/run": FALL_THROUGH,
  "POST /api/settings/gates/stop": FALL_THROUGH,
  "GET /api/settings/suggestions": FALL_THROUGH,
  "POST /api/settings/worktrees": FALL_THROUGH,
  "GET /api/settings/worktrees/check": FALL_THROUGH,
  "POST /api/settings/worktrees/cleanup": FALL_THROUGH,
  "POST /api/agents/delete": FALL_THROUGH,
  "POST /api/agents/merge": FALL_THROUGH,
  "POST /api/agents/labels": FALL_THROUGH,
  "POST /api/agents/roster-pr": FALL_THROUGH,
  "POST /api/agents/checkout": FALL_THROUGH,
  "POST /api/agents/setup": FALL_THROUGH,
  "POST /api/settings/connector": FALL_THROUGH,
  "GET /api/labels": FALL_THROUGH,
  "POST /api/projects/remove": FALL_THROUGH,
} as const satisfies Partial<RouteWorld>;
